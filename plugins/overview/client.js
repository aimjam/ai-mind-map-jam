// Overview (split view): a reduced picture of the whole map beside, above, or below the map view,
// with a frame around the area visible in the main view.
// - Drag the frame or click an empty place: the main view moves there.
// - Click a node: select it and center it in the main view.
// - Wheel: moves the frame and main view up and down. Shift+wheel moves the overview sideways, and Ctrl+wheel zooms
// it.
// - Drag with the right or middle button: moves only the overview. Bringing the frame to an edge scrolls the
// overview.
// - Drag the inner border: changes its size.
// The overview is a read-only picture. Edit in the main view.
// Fast drawing (ui.overview.fast, on by default, set in the plugin row on the Display tab) uses the layout list of the
// map view (layoutSnapshot) instead of copying elements.
// It draws one canvas: nodes as rectangles in branch colors, lines grouped by color, and text only when large enough
// to read. Only the visible area is drawn.
// Changes then cost almost nothing even with thousands of nodes. Copying took about 0.6 seconds with 3,000 nodes.
// Settings: ui.overview = { side: 'right' | 'left' | 'bottom' | 'top' | null, size: share of the screen (about 40px
// to 0.8), fast: false to copy }.
// Below 200px in width or 80px in height the heading is hidden. Then double-click fits the map, and right-click
// offers position and close.
// api is the plugin interface (ctx, see plugins/README.md). Items registered with api.on and api.registerCommand are
// removed automatically when off.
// The function returned at the end runs when the plugin is turned off or the map changes, and removes the pane,
// styles, and observers.
import { layoutSnapshot, scrollMapVertically, setViewport } from '/app/views/mapview.js';
import { wheelViewport } from '/app/mapwheel.js';
import { textFor } from '/shared/t.js';

const { t: localized } = textFor(import.meta.url);
const overviewSideLabels = {
  right: localized('Show overview on the right'),
  left: localized('Show overview on the left'),
  bottom: localized('Show overview at the bottom'),
  top: localized('Show overview at the top'),
};

export default function (api) {
  const { S, setUI, on, h, select } = api;
  const stage = document.getElementById('stage');
  if (!stage) return;
  const SIDES = ['right', 'left', 'bottom', 'top'];
  const conf = () => S.ui.overview || {};
  const sideOf = () => (SIDES.includes(conf().side) ? conf().side : null);

  // ---------- Styles ----------
  document.getElementById('ov-style')?.remove();
  document.head.append(h('style', { id: 'ov-style' }, `
#stage > .ov-pane { position: absolute; display: none; overflow: hidden; z-index: 4; cursor: pointer; background-image: none; }
#stage > .ov-pane.ov-small .ov-head { display: none; }
#stage.ov-on > .ov-pane { display: block; }
#stage.ov-on.ov-right > .view-map:not(.ov-pane) { right: var(--ov-size); }
#stage.ov-on.ov-left > .view-map:not(.ov-pane) { left: var(--ov-size); }
#stage.ov-on.ov-bottom > .view-map:not(.ov-pane) { bottom: var(--ov-size); }
#stage.ov-on.ov-top > .view-map:not(.ov-pane) { top: var(--ov-size); }
#stage.ov-right > .ov-pane { top: 0; bottom: 0; right: 0; width: var(--ov-size); border-left: 2px solid var(--line); }
#stage.ov-left > .ov-pane { top: 0; bottom: 0; left: 0; width: var(--ov-size); border-right: 2px solid var(--line); }
#stage.ov-bottom > .ov-pane { left: 0; right: 0; bottom: 0; height: var(--ov-size); border-top: 2px solid var(--line); }
#stage.ov-top > .ov-pane { left: 0; right: 0; top: 0; height: var(--ov-size); border-bottom: 2px solid var(--line); }
.ov-pane .ov-canvas { position: absolute; left: 0; top: 0; transform-origin: 0 0; pointer-events: none; }
.ov-pane .nacts, .ov-pane .nctl, .ov-pane .nexp, .ov-pane .tags-peek, .ov-pane .canvas-edit { display: none !important; }
.ov-pane .ov-frame { position: absolute; z-index: 2; box-sizing: border-box; border: 2px solid var(--accent); border-radius: 3px; background: color-mix(in srgb, var(--accent) 12%, transparent); cursor: grab; pointer-events: none; }
.ov-pane.dragging, .ov-pane.dragging .ov-frame, .ov-pane.panning { cursor: grabbing; }
.ov-pane .ov-head { position: absolute; z-index: 3; left: 6px; top: 6px; display: flex; gap: 4px; align-items: center; padding: 2px 4px 2px 8px; border-radius: 6px; background: var(--panel); color: var(--muted); font-size: 11px; box-shadow: 0 1px 3px rgba(0, 0, 0, .15); cursor: default; }
.ov-pane .ov-head button { padding: 0 6px; height: 20px; font-size: 11px; }
.ov-pane .ov-resize { position: absolute; z-index: 3; background: transparent; }
.ov-pane canvas.ov-fast { position: absolute; left: 0; top: 0; pointer-events: none; }
.ov-pane .ov-resize:hover, .ov-pane .ov-resize.dragging { background: color-mix(in srgb, var(--accent) 35%, transparent); }
#stage.ov-right .ov-resize { left: 0; top: 0; bottom: 0; width: 6px; cursor: col-resize; }
#stage.ov-left .ov-resize { right: 0; top: 0; bottom: 0; width: 6px; cursor: col-resize; }
#stage.ov-bottom .ov-resize { top: 0; left: 0; right: 0; height: 6px; cursor: row-resize; }
#stage.ov-top .ov-resize { bottom: 0; left: 0; right: 0; height: 6px; cursor: row-resize; }
`));

  // ---------- Parts ----------
  // Fast drawing is on unless set to false. Switch it in the plugin row on the Display tab (api.displayOption).
  const fast = () => conf().fast !== false;
  api.displayOption({ render: () => h('label', { class: 'ds-check', title: localized('Enable to draw simple boxes and lines with text visible when zoomed in. Disable to mirror the full map, which can slow edits on large maps.') },
    h('input', { type: 'checkbox', checked: fast(), onchange: (e) => setConf({ fast: e.target.checked }) }), localized(' Use fast overview rendering')) });
  const MIN_PX = 40; // Smallest size of the overview, converted to a share of the screen
  const minSize = (side) => { const r = stage.getBoundingClientRect(), d = side === 'top' || side === 'bottom' ? r.height : r.width; return d ? Math.min(0.1, MIN_PX / d) : 0.02; };
  document.querySelector('#stage > .ov-pane')?.remove(); // When the plugin is reloaded
  const frame = h('div', { class: 'ov-frame' });
  const resizer = h('div', { class: 'ov-resize', title: localized('Drag to resize overview') });
  const stopEv = (e) => e.stopPropagation();
  const head = h('div', { class: 'ov-head', onpointerdown: stopEv, ondblclick: stopEv },
    localized('Overview'),
    h('button', { title: localized('Fit the entire map in the overview. You can also double-click an empty area.'), onclick: () => { auto = true; fitOv(); applyOv(); drawFrame(); } }, localized('Fit')),
    h('button', { title: localized('Change the position of the overview'), onclick: (e) => sideMenu(e) }, localized('Position')),
    h('button', { title: localized('Close overview'), onclick: () => setConf({ side: null }) }, '✕'));
  // The view-map class gives nodes and background the look of the main view. The copy is for display only.
  const pane = h('div', { class: 'ov-pane view-map', title: localized('Overview: Click or drag the frame to pan the map. Click a node to select it. Scroll to move vertically, right-drag or Shift+scroll to pan the overview, and Ctrl+scroll to zoom.') }, frame, head, resizer);
  stage.append(pane);

  let clone = null, boxes = [], bbox = null;
  let fastCv = null, fastQueued = false; // Canvas for fast drawing
  let ov = { x: 0, y: 0, z: 0.2 }, auto = true; // Position and zoom of the overview (auto: always fit the whole map)

  const mainHost = () => document.querySelector('#stage > .view-map:not(.ov-pane)');
  const mainCanvas = () => mainHost()?.querySelector(':scope > .canvas');
  const vp = () => S.ui.viewport || { x: 0, y: 0, zoom: 1 };
  const shown = () => !!sideOf() && S.ui.view === 'map';

  function setConf(patch) {
    const c = { ...conf(), ...patch };
    setUI({ overview: c }, { type: 'overview', side: c.side || null });
  }
  function sideMenu(e) {
    const cur = sideOf();
    api.actions.showMenu(e.clientX, e.clientY, [
      ...SIDES.map((side) => ({ label: (cur === side ? '✓ ' : '') + overviewSideLabels[side], run: () => setConf({ side }) })),
      ...(cur ? ['-', { label: localized('Fit the entire map in the overview'), run: () => { auto = true; fitOv(); applyOv(); drawFrame(); } }, { label: localized('Close overview'), run: () => setConf({ side: null }) }] : []),
    ]);
  }

  // ---------- Placement ----------
  function applyLayout() {
    const side = sideOf();
    for (const k of SIDES) stage.classList.toggle('ov-' + k, side === k);
    stage.classList.toggle('ov-on', shown());
    const size = Math.max(minSize(side), Math.min(0.8, +conf().size || 0.3));
    stage.style.setProperty('--ov-size', (size * 100).toFixed(1) + '%');
    if (shown()) { attach(); rebuild(); }
  }

  // ---------- Copying the main view ----------
  let observed = null, mo = null, rebuildQueued = false, frameQueued = false;
  function attach() {
    const c = mainCanvas();
    if (!c || c === observed) return;
    mo?.disconnect();
    observed = c;
    mo = new MutationObserver((list) => {
      if (!shown()) return;
      if (list.some((m) => m.type === 'childList')) { if (!fast()) queueRebuild(); } else queueFrame();
    });
    mo.observe(c, { childList: true, attributes: true, attributeFilter: ['style'] });
  }
  function queueRebuild() { if (rebuildQueued) return; rebuildQueued = true; requestAnimationFrame(() => { rebuildQueued = false; rebuild(); }); }
  function queueFrame() { if (frameQueued) return; frameQueued = true; requestAnimationFrame(() => { frameQueued = false; drawFrame(); }); }

  const VARS = ['--node-w', '--clamp', '--exp-h', '--exp-w', '--map-bg', '--map-dot', '--border-a', '--bar-a', '--bg-a', '--tint', '--d1-tint', '--root-tint', '--sel-c', '--sel-a', '--sel-w'];
  function rebuild() {
    if (!shown()) return;
    attach();
    if (fast()) { rebuildFast(); return; }
    if (fastCv) { fastCv.remove(); fastCv = null; }
    const host = mainHost(), src = mainCanvas();
    if (!host || !src) return;
    for (const k of VARS) { const v = host.style.getPropertyValue(k); if (v) pane.style.setProperty(k, v); else pane.style.removeProperty(k); }
    const c = src.cloneNode(true);
    c.classList.add('ov-canvas');
    c.style.transform = '';
    c.querySelectorAll('[id]').forEach((e) => e.removeAttribute('id')); // Avoid duplicate IDs of relation arrows. The arrows of the main view are used.
    c.querySelectorAll('.canvas-edit, .edges.family').forEach((e) => e.remove()); // The family of the selected node changes without a redraw, so it is left out
    if (clone) clone.replaceWith(c); else pane.prepend(c);
    clone = c;
    boxes = [...c.querySelectorAll(':scope > .node')].map((el) => ({ id: el.dataset.id, el, x: parseFloat(el.style.left) || 0, y: parseFloat(el.style.top) || 0, w: el.offsetWidth, h: el.offsetHeight }));
    if (boxes.length) {
      bbox = { x1: Infinity, y1: Infinity, x2: -Infinity, y2: -Infinity };
      for (const b of boxes) { bbox.x1 = Math.min(bbox.x1, b.x); bbox.y1 = Math.min(bbox.y1, b.y); bbox.x2 = Math.max(bbox.x2, b.x + b.w); bbox.y2 = Math.max(bbox.y2, b.y + b.h); }
    } else bbox = null;
    markSelection();
    if (auto) fitOv();
    applyOv();
    drawFrame();
  }
  function markSelection() {
    if (fastCv) { queueFast(); return; }
    if (!clone) return;
    const sel = new Set(S.ui.selection || []);
    for (const b of boxes) b.el.classList.toggle('selected', sel.has(b.id));
  }

  // ---------- Position and zoom of the overview ----------
  function fitOv() {
    if (!bbox || !pane.clientWidth) return;
    const small = pane.classList.contains('ov-small'); // The heading is hidden when small, so use smaller margins
    const W = pane.clientWidth, H = pane.clientHeight, pad = small ? 3 : 20, top = small ? 3 : 30; // Leave room for the heading at the top
    const bw = Math.max(1, bbox.x2 - bbox.x1), bh = Math.max(1, bbox.y2 - bbox.y1);
    const z = Math.min(1, (W - pad * 2) / bw, (H - pad - top) / bh);
    ov = { z, x: W / 2 - ((bbox.x1 + bbox.x2) / 2) * z, y: top + (H - pad - top) / 2 - ((bbox.y1 + bbox.y2) / 2) * z };
  }
  function applyOv() { if (fastCv) queueFast(); else if (clone) clone.style.transform = `translate(${ov.x}px, ${ov.y}px) scale(${ov.z})`; }

  // ---------- Fast drawing: draw one canvas from the layout list ----------
  function rebuildFast() {
    if (clone) { clone.remove(); clone = null; }
    const L = layoutSnapshot();
    if (!L) return;
    boxes = L.nodes; // Also used to find the clicked node
    if (boxes.length) {
      bbox = { x1: Infinity, y1: Infinity, x2: -Infinity, y2: -Infinity };
      for (const b of boxes) { if (b.x < bbox.x1) bbox.x1 = b.x; if (b.y < bbox.y1) bbox.y1 = b.y; if (b.x + b.w > bbox.x2) bbox.x2 = b.x + b.w; if (b.y + b.h > bbox.y2) bbox.y2 = b.y + b.h; }
    } else bbox = null;
    if (!fastCv) { fastCv = h('canvas', { class: 'ov-fast' }); pane.prepend(fastCv); }
    if (auto) fitOv();
    drawFast(); drawFrame();
  }
  function queueFast() { if (fastQueued) return; fastQueued = true; requestAnimationFrame(() => { fastQueued = false; drawFast(); }); }
  function drawFast() {
    if (!fastCv || !shown()) return;
    const W = pane.clientWidth, H = pane.clientHeight, dpr = window.devicePixelRatio || 1;
    if (fastCv.width !== Math.round(W * dpr) || fastCv.height !== Math.round(H * dpr)) { fastCv.width = Math.round(W * dpr); fastCv.height = Math.round(H * dpr); fastCv.style.width = W + 'px'; fastCv.style.height = H + 'px'; }
    const ctx = fastCv.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, fastCv.width, fastCv.height);
    const z = ov.z;
    ctx.setTransform(dpr * z, 0, 0, dpr * z, dpr * ov.x, dpr * ov.y);
    const cs = getComputedStyle(pane), css = (k, d) => cs.getPropertyValue(k).trim() || d;
    const panel = css('--panel', '#fff'), line = css('--line', '#ccc'), text = css('--text', '#222'), accent = css('--accent', '#2563eb');
    // Visible area in map coordinates, slightly enlarged. Nodes outside are not drawn.
    const m = 40 / z, vx1 = -ov.x / z - m, vy1 = -ov.y / z - m, vx2 = (W - ov.x) / z + m, vy2 = (H - ov.y) / z + m;
    const inView = (b) => b.x + b.w >= vx1 && b.x <= vx2 && b.y + b.h >= vy1 && b.y <= vy2;
    // Lines, drawn together by color and width
    const groups = new Map(), N = boxes;
    for (const v of N) {
      if (v.parent < 0) continue;
      const pr = N[v.parent];
      if (!inView(v) && !inView(pr)) continue;
      const k = v.color + '|' + (v.depth === 1 ? 2.5 : 1.6) + (v.dim ? '|d' : '');
      let g = groups.get(k);
      if (!g) groups.set(k, (g = { color: v.color, w: v.depth === 1 ? 2.5 : 1.6, dim: v.dim, path: new Path2D() }));
      if (v.dir === 'down') { const x1 = pr.x + pr.w / 2, y1 = pr.y + pr.h, x2 = v.x + v.w / 2, y2 = v.y, my = (y1 + y2) / 2; g.path.moveTo(x1, y1); g.path.bezierCurveTo(x1, my, x2, my, x2, y2); }
      else { const left = v.dir === 'left', x1 = left ? pr.x : pr.x + pr.w, y1 = pr.y + pr.h / 2, x2 = left ? v.x + v.w : v.x, y2 = v.y + v.h / 2, mx = (x1 + x2) / 2; g.path.moveTo(x1, y1); g.path.bezierCurveTo(mx, y1, mx, y2, x2, y2); }
    }
    for (const g of groups.values()) { ctx.globalAlpha = g.dim ? 0.3 : 0.85; ctx.strokeStyle = g.color; ctx.lineWidth = Math.max(g.w, 1 / z); ctx.stroke(g.path); }
    ctx.globalAlpha = 1;
    // Nodes: background and branch color bar, with text only when large enough to read
    const sel = new Set(S.ui.selection || []), showText = z * 13 >= 7, bar = Math.max(4, 1.5 / z);
    ctx.fillStyle = panel; ctx.strokeStyle = line; ctx.lineWidth = 1 / z;
    const vis = [];
    for (const b of N) if (inView(b)) vis.push(b);
    for (const b of vis) { ctx.globalAlpha = b.dim ? 0.35 : 1; ctx.fillRect(b.x, b.y, b.w, b.h); }
    if (z >= 0.25) for (const b of vis) { ctx.globalAlpha = b.dim ? 0.35 : 1; ctx.strokeRect(b.x, b.y, b.w, b.h); }
    for (const b of vis) { ctx.globalAlpha = b.dim ? 0.35 : 1; ctx.fillStyle = b.color; ctx.fillRect(b.x, b.y, Math.min(bar, b.w), b.h); }
    if (showText) {
      ctx.fillStyle = text; ctx.font = '13px "Yu Gothic UI", "Meiryo UI", sans-serif'; ctx.textBaseline = 'middle';
      for (const b of vis) {
        ctx.globalAlpha = b.dim ? 0.35 : 1;
        const t = String(b.text || '').split('\n')[0], maxW = b.w - 14;
        let s1 = t;
        if (ctx.measureText(s1).width > maxW) { while (s1.length > 1 && ctx.measureText(s1 + '…').width > maxW) s1 = s1.slice(0, Math.max(1, Math.floor(s1.length * 0.8))); s1 += '…'; }
        ctx.fillText(s1, b.x + 10, b.y + Math.min(b.h / 2, 12));
      }
    }
    ctx.globalAlpha = 1;
    // Outline of selected nodes
    if (sel.size) { ctx.strokeStyle = accent; ctx.lineWidth = Math.max(3, 2 / z); for (const b of vis) if (sel.has(b.id)) ctx.strokeRect(b.x - 2, b.y - 2, b.w + 4, b.h + 4); }
  }

  /** Area visible in the main view, in map coordinates. */
  function visible() {
    const v = vp(), host = mainHost();
    if (!host) return null;
    return { x: -v.x / v.zoom, y: -v.y / v.zoom, w: host.clientWidth / v.zoom, h: host.clientHeight / v.zoom };
  }
  let lastMainViewport = null;
  function drawFrame(follow = 'both') {
    if (!shown()) return;
    const r = visible();
    if (!r) return;
    // Rounding when the main view saves its position must not reset an overview that the user moved.
    const main = vp();
    const current = { x: Math.round(main.x), y: Math.round(main.y), z: +main.zoom.toFixed(3),
      w: Math.round(r.w * main.zoom), h: Math.round(r.h * main.zoom) };
    const mainMoved = !lastMainViewport || Object.keys(current).some((key) => current[key] !== lastMainViewport[key]);
    lastMainViewport = current;
    // If the main view moved and an edge of the frame is out of sight, move the overview after it.
    // This is the same for all edges. If the frame is larger than the overview, align the side it left, so that no
    // space outside the frame shows.
    if (follow !== 'none' && mainMoved && !auto && !dragging) {
      const W = pane.clientWidth, H = pane.clientHeight, m = 4;
      const shift = (a, len, size) => len > size - 2 * m ? (a > m ? m - a : a + len < size - m ? size - m - (a + len) : 0)
        : a < m ? m - a : a + len > size - m ? size - m - (a + len) : 0;
      const dx = follow === 'both' ? shift(ov.x + r.x * ov.z, r.w * ov.z, W) : 0;
      const dy = shift(ov.y + r.y * ov.z, r.h * ov.z, H);
      if (dx || dy) { ov.x += dx; ov.y += dy; applyOv(); }
    }
    Object.assign(frame.style, { left: ov.x + r.x * ov.z + 'px', top: ov.y + r.y * ov.z + 'px', width: Math.max(6, r.w * ov.z) + 'px', height: Math.max(6, r.h * ov.z) + 'px' });
  }

  // ---------- Moving the main view ----------
  function centerMainAt(mx, my) {
    const host = mainHost();
    if (!host || !mainCanvas()) return;
    if (bbox) { mx = Math.max(bbox.x1, Math.min(bbox.x2, mx)); my = Math.max(bbox.y1, Math.min(bbox.y2, my)); }
    const v = vp();
    setViewport({ ...v, x: host.clientWidth / 2 - mx * v.zoom, y: host.clientHeight / 2 - my * v.zoom });
  }

  // ---------- Mouse in the overview ----------
  const toMap = (e) => { const r = pane.getBoundingClientRect(); return { x: (e.clientX - r.left - ov.x) / ov.z, y: (e.clientY - r.top - ov.y) / ov.z }; };
  const nodeAt = (p) => { for (let i = boxes.length - 1; i >= 0; i--) { const b = boxes[i]; if (p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h) return b; } return null; };
  let dragging = false, suppressMenu = false;
  // Drag with the right or middle button: move only the overview, as if grabbed.
  // A right click without movement opens the position menu as usual.
  function panOv(e) {
    e.preventDefault();
    const sx = e.clientX, sy = e.clientY, o0 = { ...ov };
    let moved = false;
    try { pane.setPointerCapture(e.pointerId); } catch {}
    const move = (ev) => {
      if (!moved && Math.abs(ev.clientX - sx) + Math.abs(ev.clientY - sy) < 4) return;
      if (!moved) { moved = dragging = true; auto = false; pane.classList.add('panning'); }
      ov = { ...o0, x: o0.x + ev.clientX - sx, y: o0.y + ev.clientY - sy };
      applyOv(); drawFrame();
    };
    const up = () => {
      pane.removeEventListener('pointermove', move); pane.removeEventListener('pointerup', up); pane.removeEventListener('pointercancel', up);
      pane.classList.remove('panning');
      dragging = false;
      if (moved && e.button === 2) { suppressMenu = true; setTimeout(() => { suppressMenu = false; }, 400); }
    };
    pane.addEventListener('pointermove', move); pane.addEventListener('pointerup', up); pane.addEventListener('pointercancel', up);
  }
  // When the frame is dragged near an edge, the overview scrolls that way, faster closer to the edge
  const EDGE = 36;
  function edgeSpeed(ev) {
    const r = pane.getBoundingClientRect(), f = (d) => (d < EDGE ? Math.min(1, (EDGE - d) / EDGE) : 0);
    const k = 900; // Maximum px per second
    let x = (f(ev.clientX - r.left) - f(r.right - ev.clientX)) * k, y = (f(ev.clientY - r.top) - f(r.bottom - ev.clientY)) * k;
    // Scroll only if map contents or the frame are hidden in that direction, not when everything is visible.
    // The frame counts too, so that it becomes fully visible even where it extends beyond the map.
    // The top margin is larger because of the heading, so judging by the contents alone would stop with half the
    // frame hidden at the other edges.
    if (bbox) {
      const W = pane.clientWidth, H = pane.clientHeight, m = 20, fr = visible();
      let x1 = ov.x + bbox.x1 * ov.z, x2 = ov.x + bbox.x2 * ov.z, y1 = ov.y + bbox.y1 * ov.z, y2 = ov.y + bbox.y2 * ov.z;
      if (fr) {
        const fx1 = ov.x + fr.x * ov.z, fy1 = ov.y + fr.y * ov.z, fx2 = fx1 + fr.w * ov.z, fy2 = fy1 + fr.h * ov.z, k = 4;
        // The leading edge of the frame needs to be visible within margin k. A frame as large as the overview then
        // still scrolls until that edge shows.
        x1 = Math.min(x1, fx1 + (m - k)); x2 = Math.max(x2, fx2 - (m - k));
        y1 = Math.min(y1, fy1 + (m - k)); y2 = Math.max(y2, fy2 - (m - k));
      }
      if ((x > 0 && x1 >= m) || (x < 0 && x2 <= W - m)) x = 0;
      if ((y > 0 && y1 >= m) || (y < 0 && y2 <= H - m)) y = 0;
      // Remaining hidden amount. It limits each step, so that scrolling stops exactly at the edge.
      return { x, y, rx: x > 0 ? m - x1 : x < 0 ? x2 - (W - m) : 0, ry: y > 0 ? m - y1 : y < 0 ? y2 - (H - m) : 0 };
    }
    return { x, y, rx: Infinity, ry: Infinity };
  }
  pane.addEventListener('pointerdown', (e) => {
    if (e.target === resizer) return;
    if (e.button === 1 || e.button === 2) { panOv(e); return; }
    if (e.button !== 0) return;
    e.preventDefault();
    const p0 = toMap(e), r = visible();
    if (!r) return;
    const inFrame = p0.x >= r.x && p0.x <= r.x + r.w && p0.y >= r.y && p0.y <= r.y + r.h;
    const off = inFrame ? { x: p0.x - (r.x + r.w / 2), y: p0.y - (r.y + r.h / 2) } : { x: 0, y: 0 }; // Keep the point where the frame was grabbed
    const sx = e.clientX, sy = e.clientY;
    let moved = false, last = e, raf = 0, t0 = 0;
    try { pane.setPointerCapture(e.pointerId); } catch {}
    const follow = () => { const p = toMap(last); centerMainAt(p.x - off.x, p.y - off.y); };
    // While near an edge, keep scrolling the overview and keep the frame (the main view) under the mouse.
    // A timer gives the same speed everywhere, without depending on screen refreshes.
    const tick = () => {
      raf = 0;
      if (!dragging) return;
      const sp = edgeSpeed(last);
      if (!sp.x && !sp.y) { t0 = 0; return; }
      const t = performance.now(), dt = t0 ? Math.min(0.05, (t - t0) / 1000) : 1 / 60;
      t0 = t;
      auto = false;
      const step = (v, rest) => Math.sign(v) * Math.min(Math.abs(v * dt), Math.max(0, rest));
      ov = { ...ov, x: ov.x + step(sp.x, sp.rx), y: ov.y + step(sp.y, sp.ry) };
      applyOv(); follow(); drawFrame();
      raf = setTimeout(tick, 16);
    };
    const move = (ev) => {
      if (!moved && Math.abs(ev.clientX - sx) + Math.abs(ev.clientY - sy) < 4) return;
      moved = dragging = true;
      last = ev;
      pane.classList.add('dragging');
      follow();
      if (!raf) { const sp = edgeSpeed(ev); if (sp.x || sp.y) { t0 = 0; raf = setTimeout(tick, 16); } }
    };
    const up = (ev) => {
      pane.removeEventListener('pointermove', move); pane.removeEventListener('pointerup', up); pane.removeEventListener('pointercancel', up);
      if (raf) clearTimeout(raf);
      raf = 0;
      pane.classList.remove('dragging');
      dragging = false;
      if (moved || ev.type !== 'pointerup') return;
      const n = nodeAt(p0);
      if (n) { select([n.id]); centerMainAt(n.x + n.w / 2, n.y + n.h / 2); }
      else centerMainAt(p0.x, p0.y);
    };
    pane.addEventListener('pointermove', move); pane.addEventListener('pointerup', up); pane.addEventListener('pointercancel', up);
  });
  pane.addEventListener('wheel', (e) => {
    e.preventDefault(); e.stopPropagation();
    if (!e.ctrlKey && !e.shiftKey && e.deltaY) {
      scrollMapVertically(e);
      drawFrame('vertical');
      return;
    }
    const { x, y, zoom } = wheelViewport(e, pane, { x: ov.x, y: ov.y, zoom: ov.z }, 0.02, 2);
    ov = { x, y, z: zoom };
    auto = false;
    applyOv(); drawFrame('none');
  }, { passive: false });
  pane.addEventListener('dblclick', (e) => { e.preventDefault(); if (!nodeAt(toMap(e))) { auto = true; fitOv(); applyOv(); drawFrame(); } });
  pane.addEventListener('contextmenu', (e) => { e.preventDefault(); if (suppressMenu) { suppressMenu = false; return; } sideMenu(e); });
  pane.addEventListener('mousedown', (e) => { if (e.button === 1) e.preventDefault(); }); // Prevent autoscroll with the middle button

  // Drag the border to change the size
  resizer.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault(); e.stopPropagation();
    try { resizer.setPointerCapture(e.pointerId); } catch {}
    resizer.classList.add('dragging');
    const side = sideOf();
    let size = +conf().size || 0.3;
    const move = (ev) => {
      const r = stage.getBoundingClientRect();
      size = side === 'right' ? (r.right - ev.clientX) / r.width : side === 'left' ? (ev.clientX - r.left) / r.width
        : side === 'bottom' ? (r.bottom - ev.clientY) / r.height : (ev.clientY - r.top) / r.height;
      size = Math.max(minSize(side), Math.min(0.8, size));
      stage.style.setProperty('--ov-size', (size * 100).toFixed(1) + '%');
    };
    const up = () => {
      resizer.removeEventListener('pointermove', move); resizer.removeEventListener('pointerup', up); resizer.removeEventListener('pointercancel', up);
      resizer.classList.remove('dragging');
      setConf({ size: +size.toFixed(3) });
    };
    resizer.addEventListener('pointermove', move); resizer.addEventListener('pointerup', up); resizer.addEventListener('pointercancel', up);
  });

  // Fit the overview and frame again after a size change (border, window, or side panels)
  const ro = new ResizeObserver(() => { if (!shown()) return; pane.classList.toggle('ov-small', pane.clientWidth < 200 || pane.clientHeight < 80); if (auto) { fitOv(); applyOv(); } else if (fastCv) queueFast(); drawFrame(); });
  ro.observe(pane);
  const watchHost = () => { const hst = mainHost(); if (hst && !hst.dataset.ovWatched) { hst.dataset.ovWatched = '1'; ro.observe(hst); } };

  // ---------- Events ----------
  on('ui', (patch = {}) => {
    if ('overview' in patch || 'view' in patch) { applyLayout(); watchHost(); return; }
    if (!shown()) return;
    if ('selection' in patch) markSelection();
    if ('viewport' in patch) queueFrame();
    if (!observed || observed !== mainCanvas()) { watchHost(); rebuild(); }
  });
  let wasFast = null;
  on('doc', () => {
    if (!shown()) return;
    const f = fast();
    if (f !== wasFast) { wasFast = f; rebuild(); return; }
    if (!f) { watchHost(); queueRebuild(); }
  });
  on('map-layout', () => { if (shown() && fast()) { watchHost(); rebuildFast(); } }); // Fast drawing: draw from the layout list after the map view has rendered
  on('ui', (p = {}) => { if (fastCv && ('display' in p)) queueFast(); }); // Redraw when the theme or color settings change

  api.registerCommand({ id: 'overview', label: localized('Overview'), title: localized('Show the whole map and its current viewport. Drag the frame to pan the map.'), run: () => {
    const e = window.event;
    const r = e?.target?.getBoundingClientRect?.();
    sideMenu(r ? { clientX: r.left, clientY: r.bottom + 4 } : { clientX: 200, clientY: 60 });
  } });

  applyLayout();
  watchHost();

  // ---------- Cleanup when turned off or when the map changes ----------
  return () => {
    mo?.disconnect(); ro.disconnect();
    pane.remove(); fastCv = null;
    document.getElementById('ov-style')?.remove();
    for (const k of SIDES) stage.classList.remove('ov-' + k);
    stage.classList.remove('ov-on');
    stage.style.removeProperty('--ov-size');
    const hst = mainHost(); if (hst) delete hst.dataset.ovWatched;
  };
}

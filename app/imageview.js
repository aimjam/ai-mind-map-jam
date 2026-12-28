// Linked images (png, jpg, gif, webp, svg, and others)
// - Web images (https://…) are shown directly. Images on this computer (C:\…) are loaded with read_image on the
// server,
// because the browser cannot read them from this page
// - openImageViewer: large window over the screen (wheel zooms, dragging moves, ← → change the image, Esc closes)
// - attachHoverPreview: small preview on hover (if the display setting ui.display.imgHover is on)
// - Pinned images determine the node size from the size of the loaded image (imageInfo, used by views/mapview.js)
import { h, call } from '/app/core.js';
import { openLocalLink, openWebLink, canLaunch, launchSettings } from '/app/launch.js';
import { isLocalLink, cleanLink, linkName } from '/shared/model.js';
import { textFor } from '/shared/t.js';

const { t } = textFor(import.meta.url);

const loaded = new Map(); // Link to { src, w, h } (loaded)
const loading = new Map(); // Link to Promise (loading)
const failed = new Map(); // Link to error message

/** Information on a loaded image, or undefined. Used synchronously while rendering */
export const imageInfo = (link) => loaded.get(cleanLink(link));
/** Message if loading failed */
export const imageError = (link) => failed.get(cleanLink(link));

/** Load an image and return { src, w, h } (w and h are the original size). Each link is loaded only once */
export function loadImage(link) {
  const key = cleanLink(link);
  if (loaded.has(key)) return Promise.resolve(loaded.get(key));
  if (loading.has(key)) return loading.get(key);
  const p = (async () => {
    const src = isLocalLink(key) ? (await call('read_image', { path: key })).dataUrl : key;
    const info = await new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve({ src, w: img.naturalWidth || 300, h: img.naturalHeight || 200 });
      img.onerror = () => reject(new Error(t('Could not load the image')));
      img.src = src;
    });
    loaded.set(key, info); failed.delete(key);
    return info;
  })();
  loading.set(key, p);
  p.catch((err) => failed.set(key, err.message || String(err))).finally(() => loading.delete(key));
  return p;
}
/** Load again, after the file was replaced */
export function reloadImage(link) {
  const key = cleanLink(link);
  loaded.delete(key); failed.delete(key);
  return loadImage(key);
}

/** Original size (w, h) reduced to fit the maximum width and height, never enlarged */
export function fitSize(w, h, maxW, maxH) {
  const k = Math.min(1, maxW / w, maxH / h);
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}

/** Open in the original app (image on this computer) or a new tab (web image) */
function openOriginal(link) {
  const key = cleanLink(link);
  if (isLocalLink(key)) {
    if (!canLaunch(key) || launchSettings().confirm) closeImageViewer(); // Do not hide the confirmation behind the image
    openLocalLink(key);
  } else openWebLink(key);
}

// ---------- Large window ----------
let viewer = null;
/**
 * Show an image large over the screen.
 * list: images to step through [{ link, title, id }] (← → moves, and onMove(item) is called)
 */
export function openImageViewer(link, { title = '', list = null, onMove = null } = {}) {
  closeImageViewer();
  const items = list?.length ? list : [{ link, title }];
  let idx = Math.max(0, items.findIndex((x) => cleanLink(x.link) === cleanLink(link)));
  let zoom = 1, x = 0, y = 0, fitZoom = 1, info = null;

  const img = h('img', { class: 'iv-img', draggable: 'false', alt: '' });
  const stage = h('div', { class: 'iv-stage' }, img);
  const msg = h('div', { class: 'iv-msg' });
  const cap = h('span', { class: 'iv-title' });
  const zoomLabel = h('span', { class: 'iv-zoom' });
  const count = h('span', { class: 'iv-count' });
  const btn = (label, tip, run) => h('button', { title: tip, onclick: (e) => { e.stopPropagation(); run(); } }, label);
  const prevBtn = btn('‹', t('Previous image (←)'), () => go(-1)), nextBtn = btn('›', t('Next image (→)'), () => go(1));
  const bar = h('div', { class: 'iv-bar' },
    cap, count,
    h('span', { class: 'iv-tools' },
      btn(t('Fit'), t('Fit to screen (0)'), () => { setZoom(fitZoom); center(); }),
      btn(t('100%'), t('Original size (1)'), () => { setZoom(1); center(); }),
      btn('－', t('Zoom out (-)'), () => zoomAt(1 / 1.25)), zoomLabel, btn('＋', t('Zoom in (+)'), () => zoomAt(1.25)),
      btn('↻', t('Reload if the source file has changed'), () => show(true)),
      btn(t('↗ Open'), t('Open in the source app or a new tab'), () => openOriginal(items[idx].link)),
      btn('✕', t('Close (Esc)'), closeImageViewer)));
  const root = h('div', { class: 'iv', tabindex: '-1', onpointerdown: (e) => { if (e.target === root || e.target === stage) closeIfClick(e); } },
    bar, stage, msg, items.length > 1 ? prevBtn : null, items.length > 1 ? nextBtn : null);
  prevBtn.classList.add('iv-nav', 'prev'); nextBtn.classList.add('iv-nav', 'next');

  const apply = () => { img.style.transform = `translate(${x}px, ${y}px) scale(${zoom})`; zoomLabel.textContent = Math.round(zoom * 100) + '%'; };
  const setZoom = (z) => { zoom = Math.max(0.02, Math.min(32, z)); apply(); };
  const center = () => { if (!info) return; const r = stage.getBoundingClientRect(); x = (r.width - info.w * zoom) / 2; y = (r.height - info.h * zoom) / 2; apply(); };
  // Zoom around the screen position (cx, cy)
  const zoomAt = (k, cx, cy) => {
    const r = stage.getBoundingClientRect(); const px = (cx ?? r.left + r.width / 2) - r.left, py = (cy ?? r.top + r.height / 2) - r.top;
    const nz = Math.max(0.02, Math.min(32, zoom * k)); x = px - (px - x) * (nz / zoom); y = py - (py - y) * (nz / zoom); zoom = nz; apply();
  };
  async function show(reload = false) {
    const it = items[idx];
    cap.textContent = it.title || linkName(it.link); cap.title = cleanLink(it.link);
    count.textContent = items.length > 1 ? `${idx + 1} / ${items.length}` : '';
    img.style.visibility = 'hidden'; msg.textContent = t('Loading…'); msg.hidden = false; info = null;
    try {
      const got = await (reload ? reloadImage(it.link) : loadImage(it.link));
      if (items[idx] !== it || viewer?.root !== root) return; // Moved to another image or closed while waiting
      info = got; img.src = got.src;
      Object.assign(img.style, { width: got.w + 'px', height: got.h + 'px' });
      const r = stage.getBoundingClientRect();
      fitZoom = Math.min(1, (r.width - 32) / got.w, (r.height - 32) / got.h);
      setZoom(fitZoom); center();
      img.style.visibility = ''; msg.hidden = true;
    } catch (err) { msg.textContent = t('Could not display the image: ') + (err.message || err); }
  }
  function go(d) {
    if (items.length < 2) return;
    idx = (idx + d + items.length) % items.length;
    onMove?.(items[idx]);
    show();
  }
  // Dragging moves the image. A click on the background without dragging closes the window
  let drag = null;
  function closeIfClick(e) { const sx = e.clientX, sy = e.clientY; const up = (u) => { removeEventListener('pointerup', up); if (Math.hypot(u.clientX - sx, u.clientY - sy) < 4 && !drag?.moved) closeImageViewer(); }; addEventListener('pointerup', up); }
  stage.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    drag = { sx: e.clientX, sy: e.clientY, x, y, moved: false };
    stage.setPointerCapture(e.pointerId); stage.classList.add('grab');
  });
  stage.addEventListener('pointermove', (e) => {
    if (!drag) return;
    if (Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) > 3) drag.moved = true;
    x = drag.x + e.clientX - drag.sx; y = drag.y + e.clientY - drag.sy; apply();
  });
  const endDrag = () => { stage.classList.remove('grab'); setTimeout(() => { drag = null; }, 0); };
  stage.addEventListener('pointerup', endDrag); stage.addEventListener('pointercancel', endDrag);
  stage.addEventListener('dblclick', (e) => { if (Math.abs(zoom - fitZoom) < 0.01) zoomAt(1 / zoom, e.clientX, e.clientY); else { setZoom(fitZoom); center(); } });
  root.addEventListener('wheel', (e) => { e.preventDefault(); e.stopPropagation(); zoomAt(Math.exp(-e.deltaY * 0.0015), e.clientX, e.clientY); }, { passive: false });
  const onKey = (e) => {
    if (e.key === 'Escape') closeImageViewer();
    else if (e.key === 'ArrowLeft') go(-1);
    else if (e.key === 'ArrowRight') go(1);
    else if (e.key === '+' || e.key === ';') zoomAt(1.25);
    else if (e.key === '-') zoomAt(1 / 1.25);
    else if (e.key === '0') { setZoom(fitZoom); center(); }
    else if (e.key === '1') { setZoom(1); center(); }
    else return;
    e.preventDefault(); e.stopPropagation(); // Keep the keys from the map, where ← → would move between nodes
  };
  document.addEventListener('keydown', onKey, true);
  const onResize = () => { if (!info) return; const r = stage.getBoundingClientRect(); fitZoom = Math.min(1, (r.width - 32) / info.w, (r.height - 32) / info.h); };
  addEventListener('resize', onResize);
  viewer = { root, cleanup: () => { document.removeEventListener('keydown', onKey, true); removeEventListener('resize', onResize); } };
  document.body.append(root);
  root.focus();
  show();
}
export function closeImageViewer() {
  if (!viewer) return;
  viewer.cleanup(); viewer.root.remove(); viewer = null;
}

// ---------- Small preview on hover ----------
let tip = null, tipTimer = 0;
/** Show a small preview of the linked image when hovering over el */
export function attachHoverPreview(el, link) {
  attachPreviewTip(el, async () => {
    const info = await loadImage(link);
    const s = fitSize(info.w, info.h, 280, 220);
    return [h('img', { src: info.src, style: { width: s.w + 'px', height: s.h + 'px' } }), h('div', { class: 'img-tip-cap' }, t('{value1} ({value2} × {value3}). Click to enlarge.', { value1: (linkName(link)), value2: (info.w), value3: (info.h) }))];
  }, t('Could not display the image'));
}

/** Show a small preview of the link on hover. */
export function attachPreviewTip(el, load, errorLabel) {
  el.addEventListener('mouseenter', () => {
    clearTimeout(tipTimer);
    tipTimer = setTimeout(async () => {
      if (!el.isConnected) return;
      hideTip();
      const box = h('div', { class: 'img-tip' }, h('span', { class: 'muted' }, t('Loading…')));
      tip = box; document.body.append(box); place(box, el);
      try {
        const content = await load();
        if (tip !== box) return;
        if (!el.isConnected) { hideTip(); return; }
        box.replaceChildren(...content);
        place(box, el);
      } catch (err) { if (tip === box) { box.replaceChildren(h('span', { class: 'muted' }, `${errorLabel}: ${err.message || err}`)); place(box, el); } }
    }, 250);
  });
  el.addEventListener('mouseleave', () => { clearTimeout(tipTimer); hideTip(); });
  el.addEventListener('pointerdown', () => { clearTimeout(tipTimer); hideTip(); });
}
function hideTip() { tip?.remove(); tip = null; }
/** Place the preview below the element, or above if it does not fit */
function place(box, el) {
  const r = el.getBoundingClientRect(), b = box.getBoundingClientRect();
  let left = Math.min(innerWidth - b.width - 8, Math.max(8, r.left));
  let top = r.bottom + 6;
  if (top + b.height > innerHeight - 8) top = Math.max(8, r.top - b.height - 6);
  Object.assign(box.style, { left: left + 'px', top: top + 'px' });
}

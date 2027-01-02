// Map view: draws the diagram (nodes as HTML, lines and groups as SVG) and handles the mouse
import { clipScroll, unclipScroll, refreshClipScrolls } from '/app/clipscroll.js';
import { resizeGrip } from '/app/resizegrip.js';
import { attachTextPeek, hideTextPeek } from '/app/clamp.js';
import { wheelScroll, wheelViewport, zoomViewportAt } from '/app/mapwheel.js';
import { S, on, emit, act, notify, lockOver, structOn, nodeButtonKey, branchColor, optionColor, select, setUI, topIndex, visibleTree, layouts, registerView, h, PALETTE, attrChips, filterLabel, filterGroups, toggleGroupFilter, displaySettings, decorationsFor, decorators, embeds, chipFilters, calcMap, currentTheme, pluginErrors, nodeButtons, selTops, keyHints, tagColor, service, tagPath } from '/app/core.js';
import { inlineInput } from '/app/inline.js';
import { isSystemKey, isLocalLink, cleanLink, webLink, linkLooksFile, linkIsImage, linkExt, showRules } from '/shared/model.js';
import { imageInfo, imageError, loadImage, reloadImage, fitSize, openImageViewer, attachHoverPreview } from '/app/imageview.js';
import { openLocalLink, canLaunch, isBlockedFile, linkIcon } from '/app/launch.js';
import { openTagPicker, openSysTagPicker, openBranchFilter } from '/app/pickers.js';
import { editing, beginEdit, beginEditNote, caretOffsetAt, toggleCollapse, nodeMenu, showMenu, panelMenuItem, addChild, addSibling, finishEditKeep, editKeyHints, noteEditKeyHints, LONG_TAG, askAICheck, openLinkFile } from '/app/actions.js';
import { perfAdd } from '/app/perf.js';
import { groupActions, groupMenuItems } from '/app/struct.js';
import { isGroupId } from '/shared/struct.js';
import { IS_VIEW } from '/app/subwindow.js';
import { EMBED_TAG, LEGACY_EMBED_TAG } from '/shared/reserved.js';
import { textFor, localizedError } from '/shared/t.js';

const { t: localized, tn } = textFor(import.meta.url);

const NS = 'http://www.w3.org/2000/svg';
const svgEl = (tag, attrs = {}) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };

let host, canvas, svg, famSvg, pos = new Map(), vroot = null, needFit = false, pendingCmd = null;
let deco = null; // Area covered by group outlines and labels, included when fitting the whole map

function mount(el) {
  host = el;
  svg = svgEl('svg', { class: 'edges', width: 1, height: 1 });
  famSvg = svgEl('svg', { class: 'edges family', width: 1, height: 1 }); // Below the lines: parent and siblings of the selected node
  canvas = h('div', { class: 'canvas' }, famSvg, svg);
  host.append(canvas);
  // Zoom takes priority over scrollable node contents, even when dragging across a node.
  host.addEventListener('wheel', (e) => { if (e.ctrlKey || backgroundPress) { e.stopPropagation(); onWheel(e); } }, { capture: true, passive: false });
  host.addEventListener('wheel', (e) => { if (!e.ctrlKey && !backgroundPress) onWheel(e); }, { passive: false });
  host.addEventListener('pointerdown', onPointerDown);
  // Prevent the browser's own actions: middle-button autoscroll, text selection, and drag and drop
  host.addEventListener('mousedown', (e) => {
    if (e.button === 1 || (!editing && !nativeTarget(e.target))) {
      e.preventDefault();
      const sel = getSelection?.();
      if (sel && !sel.isCollapsed && !nativeTarget(document.activeElement)) sel.removeAllRanges(); // Also clear any remaining text selection
    }
  });
  host.addEventListener('dragstart', (e) => { if (!nativeTarget(e.target)) e.preventDefault(); });
  host.addEventListener('dblclick', (e) => { const n = e.target.closest('.node'); if (n && !isGroupId(n.dataset.id) && !e.target.closest('.nacts, .nctl, .icons, .tags, .tags-peek, .cmark, .mark, .npin, .nimg')) beginEdit(n.dataset.id); });
  host.addEventListener('contextmenu', (e) => {
    // Some browsers request the menu on press, others on release.
    if (backgroundPress?.right) { backgroundPress.earlyMenu = true; e.preventDefault(); return; }
    if (suppressMenu) { suppressMenu = false; e.preventDefault(); return; }
    const n = e.target.closest('.node');
    if (n && isGroupId(n.dataset.id)) { e.preventDefault(); const v = pos.get(n.dataset.id); if (v) showMenu(e.clientX, e.clientY, groupMenuItems(v)); }
    else if (n) nodeMenu(e, n.dataset.id);
    else { e.preventDefault(); backgroundMenu(e); }
  });
  makeBars();
  // The map frame never scrolls (overflow: hidden). Browsers still scroll it to reveal an element, for example when
  // an input gets
  // focus or a node changes height. That also moves the custom scrollbars at the edges into the middle of the screen.
  // Set the scroll back to 0 at once and move the viewport by the same amount, so the revealed part stays visible.
  host.addEventListener('scroll', () => {
    const dx = host.scrollLeft, dy = host.scrollTop;
    if (!dx && !dy) return;
    host.scrollLeft = 0; host.scrollTop = 0;
    const v = vp();
    setViewport({ ...v, x: v.x - dx, y: v.y - dy });
  });
  // Keep the viewport within its limits when the screen size changes
  new ResizeObserver(() => {
    if (needFit && host.clientWidth) { fit(); return; }
    const c = vp(), o = clampViewport(c);
    if (Math.abs(o.x - c.x) > 0.5 || Math.abs(o.y - c.y) > 0.5) setViewport(o); else updateBars();
  }).observe(host);
}

// ---------- Color of the root node ----------
// Convert #rgb, #rrggbb, or rgb() to [r, g, b]. Returns null if unreadable.
function rgbOf(c) {
  const s = String(c || '').trim();
  let m = /^#([0-9a-f]{3})$/i.exec(s);
  if (m) return [...m[1]].map((x) => parseInt(x + x, 16));
  m = /^#([0-9a-f]{6})/i.exec(s);
  if (m) return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16));
  m = /rgba?\(\s*(\d+)\D+(\d+)\D+(\d+)/.exec(s);
  return m ? [+m[1], +m[2], +m[3]] : null;
}
const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const mixRgb = (a, b, p) => a.map((x, i) => x * p + b[i] * (1 - p));
function luminance(rgb) {
  const v = rgb.map((x) => x / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
}
const contrastRgb = (a, b) => { const x = luminance(a), y = luminance(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
/**
 * Text color of the root node. Calculates the visible background from the chosen color, its strength, and its
 * opacity, then
 * returns the more readable of the theme's root text color (--root-text) and normal text color (--text).
 * Returns null when the theme color is unchanged, so that --root-text applies.
 */
function rootTextColor(st, ds) {
  const tint = Math.max(0, Math.min(100, +ds.rootTint)) / 100, a = Math.max(0, Math.min(100, +ds.nodeBgOpacity)) / 100;
  if (!st.color && tint >= 1 && a >= 1) return null;
  const rc = rgbOf(st.color || cssVar('--root-bg')), panel = rgbOf(cssVar('--panel')), mapBg = rgbOf(ds.bgColor || cssVar('--theme-map-bg'));
  const t1 = cssVar('--root-text'), t2 = cssVar('--text'), c1 = rgbOf(t1), c2 = rgbOf(t2);
  if (!rc || !panel || !mapBg || !c1 || !c2) return null;
  const bg = mixRgb(mixRgb(rc, panel, Number.isFinite(tint) ? tint : 1), mapBg, Number.isFinite(a) ? a : 1);
  return contrastRgb(c1, bg) >= contrastRgb(c2, bg) ? t1 : t2;
}

// ---------- Rendering ----------
// Time spent on chips and plugin decorations while creating nodes, for performance records
let chipMs = 0, decoMs = 0;
/**
 * Groups of an arrangement (temporary nodes that are not in the map data): name, count, and buttons that change the
 * scale or show only that group
 */
function groupEl(v, color) {
  const g = v.group, el = h('div', { class: `node grp d${Math.min(v.depth, 3)}`, 'data-id': v.node.id, style: { '--c': color }, title: tn('{name} ({count} nodes)\nClick to select all nodes in this group', g.ids.length, { name: g.label }) },
    h('span', { class: 'text' }, v.node.text), h('span', { class: 'grp-n' }, String(g.ids.length)));
  el.append(h('span', { class: 'nacts', onpointerdown: stop }, groupActions(v).map((a) => h('button', { title: a.title, disabled: a.disabled, onclick: (e) => { e.stopPropagation(); a.run(); } }, a.label))));
  if (v.hasKids) el.append(h('span', { class: 'nctl', onpointerdown: stop },
    h('button', { class: 'toggle' + (v.collapsed ? ' closed' : ''), title: v.collapsed ? localized('Expand ({count} hidden)', { count: v.hidden }) : localized('Collapse'), onclick: (e) => { e.stopPropagation(); toggleCollapse(v.node.id); } }, v.collapsed ? '＋' + v.hidden : '−')));
  return el;
}
function nodeEl(v, color) {
  if (v.group) return groupEl(v, color);
  const n = v.node, st = n.style || {};
  const tChip = performance.now();
  // Chips shown only on selection or hover are laid over the space below the node, so that they do not change its
  // size or the layout.
  // Icon tags (named with emoji) put just the emoji before the text. Other chips go below the text.
  const all = attrChips(n), icons = all.filter((c) => c.classList.contains('icon-tag')), rest = all.filter((c) => !c.classList.contains('icon-tag'));
  // Plugin decorations (decorationsFor in app/core.js). where: 'marks' = after the chips, such as 💬N; 'chips' = last
  // among the chips; 'before-text'; 'below' = under the node; 'bar' = place of the breakdown bar
  chipMs += performance.now() - tChip;
  const tDeco = performance.now();
  const chips = [...rest.filter((c) => !c.classList.contains('peek')), ...decorationsFor('chips', n, v)], peeks = rest.filter((c) => c.classList.contains('peek'));
  decoMs += performance.now() - tDeco;
  const ds = displaySettings(), note = ds.notes !== false ? n.note : ''; // Hidden when notes are off in the toolbar
  // Pinned full text (textPinned): show all text and use that size for the layout. Text beyond the limit scrolls
  // inside the node.
  const tp = !!n.textPinned;
  // An image link shows 🖼, which opens a large view. With linkPinned, the image appears in the node between the text
  // and the note.
  const isImg = ds.links !== false && !!n.link && linkIsImage(n.link);
  const linkPreview = ds.links !== false && n.link ? service('markdownLink') : null;
  const previewMark = linkPreview?.mark(n, ds);
  const emb = v.embeds || embedInfo(n); // Frames drawn by plugins, such as pinned images and Mermaid diagrams
  const embW = emb.reduce((m, e) => Math.max(m, e.size.w), 0);
  // Root node: the chosen color (--root-c) and a text color readable on it (--root-fg)
  const rootFg = v.depth === 0 ? rootTextColor(st, ds) : null;
  const rootStyle = v.depth === 0 ? { ...(st.color ? { '--root-c': st.color } : {}), ...(rootFg ? { '--root-fg': rootFg } : {}) } : {};
  const el = h('div', { class: `node d${Math.min(v.depth, 3)}${v.dim ? ' dim' : ''}${v.hit ? ' hit' : ''}${note ? ' has-note' : ''}${tp ? ' text-pinned' : ''}${emb.length ? ' has-embed' : ''}${lockOver(n.id) ? ' locked' : ''}`, 'data-id': n.id, style: { '--c': st.color || color, ...rootStyle, ...(v.hitColor ? { '--hl': v.hitColor } : {}), ...(embW ? { '--embed-w': embW + 'px' } : {}) } },
    icons.length ? h('span', { class: 'icons', title: localized('Icon tags (click to edit tags and attributes)'), onpointerdown: stop, onclick: (e) => quick(e, n.id, (a) => openTagPicker(a, { focusKey: e.target.closest('.tag')?.dataset.key })) }, icons) : null,
    decorationsFor('before-text', n, v),
    h('span', { class: 'text' + (!tp && displaySettings().clampLines > 0 ? ' clamp' : ''),
    }, n.text),
    chips.length ? h('span', { class: 'tags', title: localized('Click to edit tags and attributes'), onpointerdown: stop, onclick: (e) => {
      const key = e.target.closest('.tag')?.dataset.key;
      // System tags open the list of system tags, which looks like the tag window. Click a name there to filter.
      if (key && isSystemKey(key)) { quick(e, n.id, (a) => openSysTagPicker(a, { focusKey: key })); return; }
      quick(e, n.id, (a) => openTagPicker(a, { focusKey: key }));
    } }, chips) : null,
    decorationsFor('marks', n, v), // Plugin marks, such as 💬N for comments to AI, after the chips and before 📝
    note ? h('span', { class: 'mark note', title: localized('Note (click to edit):\n{note}', { note: n.note }), onpointerdown: stop, onclick: (e) => quick(e, n.id, () => beginEditNote(n.id)) }, '📝') : null,
    // Link: click to open a new tab. As with ordinary links, it can be dragged to the tab bar or window of another
    // browser.
    // Pressing it does not start a map drag or selection, and the browser handles the drag.
    // Local files and folders show 📄 or 📁 and open in the default app through open_path on the server, since
    // browsers cannot open them.
    // Image links show 🖼 and open a large view. Ctrl or Shift with a click opens them like ordinary links.
    isImg ? imageMark(n, ds) : previewMark || (
    // Files open in an app only if their type is allowed on the Display tab, after confirmation. Shortcuts and batch
    // files show ▶️.
    // Types that cannot be opened have a dimmed mark, and clicking it explains why. Folders open in the file manager
    // (app/launch.js).
    ds.links !== false && n.link && isLocalLink(n.link) ? h('span', { class: 'mark nlink nfile' + (isBlockedFile(n.link) ? ' nblocked' : ''), role: 'button',
      title: localized('{path}\n{action} Right-click to open the containing folder or copy the path.', { path: cleanLink(n.link), action: (!linkExt(n.link) ? localized('Click to open link') : canLaunch(n.link) ? localized('Click to open. The file type is allowed in Display settings.') : localized('Click to see why the file cannot open')) }),
      onpointerdown: stop, onmousedown: stop, onclick: (e) => { e.stopPropagation(); openLinkFile(n); } }, linkIcon(n.link))
    : ds.links !== false && n.link ? h('a', { class: 'mark nlink', href: webLink(n.link), target: '_blank', rel: 'noopener', draggable: 'true', title: localized('{url}\nClick to open, or drag into a browser tab.', { url: n.link }),
      onpointerdown: stop, onmousedown: stop, onclick: stop }, '🔗') : null),
    // Plugin frames, between the text and the note (plugins/image/ draws pinned images). They are part of the node
    // size in the layout.
    emb.map((e) => h('span', { class: 'nembed-row' }, embedBox(n, e))), // Full-width wrapper, so that each frame starts on a new line
    // Pinned note (or all notes when Show all notes is on): stays on the map; click to edit directly.
    note && (n.notePinned || ds.notesAll) ? h('span', {
      class: 'npin' + (n.notePinned ? '' : ' npin-all'),
      title: n.notePinned ? localized('Pinned note (click to edit)') : localized('Note (click to edit)'),
      onpointerdown: stop,
      onclick: (e) => {
        const caret = !getSelection()?.toString() ? caretOffsetAt(e.currentTarget, e.clientX, e.clientY) : null;
        quick(e, n.id, () => beginEditNote(n.id, { caret }));
      },
    }, n.note) : null,
  );
  if (tp) { el.querySelector('.text').after(h('span', { class: 'nbreak' })); el.append(pinButton(n.id, true)); } // The button goes at the right end of the row below the text, like the "…" button
  if (peeks.length) el.append(h('span', { class: 'tags-peek', onpointerdown: stop }, peeks));
  for (const d of decorationsFor('below', n, v)) el.append(d); // Plugin decorations below the node
  for (const d of decorationsFor('bar', n, v)) el.append(d);   // Plugin decorations at the breakdown bar (branch analysis, plugins/analysis/)
  if (st.shape) el.classList.add('shape-' + st.shape);
  const dots = (S.doc.groups || []).filter((g) => g.kind === 'set' && g.nodeIds.includes(n.id));
  if (dots.length) el.append(h('span', { class: 'gdots' }, dots.map((g) => h('i', { style: { background: g.color }, title: g.name }))));
  // Small buttons shown on hover, for quick additions such as reactions.
  // The Display tab chooses which ones appear (btnTag, btnCheck, btnChild, btnSibling, and the
  // keys of plugin buttons in ui.display), and btnAll hides all of them.
  // During text editing, the edit is saved first. A new node keeps its empty text (finishEditKeep) and is removed on
  // moving to another node if nothing was added.
  const keep = (e, run) => { e.stopPropagation(); const anchor = e.currentTarget.closest('.node'); finishEditKeep(n.id, () => { if (!(S.ui.selection || []).includes(n.id) || S.ui.selection.length > 1) select([n.id]); run(anchor); }); };
  const acts = ds.btnAll === false ? [] : [
    ds.btnTag !== false ? h('button', { title: localized('Edit tags, attributes, and icons (Ctrl+Shift+3)'), onclick: (e) => keep(e, (a) => openTagPicker(a)) }, h('small', {}, '+'), localized('Tags')) : null,
    // Plugin buttons, such as the one that adds a comment to AI (nodeButtons in app/core.js)
    ...nodeButtons.filter((b) => { try { return ds[nodeButtonKey(b)] !== false && (!b.show || b.show(ds)); } catch { return false; } }).map((b) => h('button', { title: b.title || '', onclick: (e) => keep(e, (a) => b.run(a, n)) }, [b.label].flat().map((x) => (x instanceof Node ? x.cloneNode(true) : x)))), // Every node needs its own copy of an element
    ds.btnCheck !== false ? h('button', { title: localized('Ask AI to check (Ctrl+Shift+K). Sends “Check this” with the parents, siblings, and children after 3 seconds. Move the mouse or press a key to cancel.'), onclick: (e) => keep(e, () => askAICheck()) }, localized('AI check')) : null,
    ds.btnChild !== false ? h('button', { title: localized('Add child node (Tab)'), onclick: (e) => keep(e, () => addChild()) }, h('small', {}, '+'), localized('Children')) : null,
    ds.btnSibling !== false && v.depth > 0 ? h('button', { title: localized('Add sibling node (Enter)'), onclick: (e) => keep(e, () => addSibling()) }, h('small', {}, '+'), localized('Sibling')) : null,
  ].filter(Boolean);
  // Keep focus in the text editor when pressed. Losing focus would save the edit, or delete the node if empty.
  if (acts.length) el.append(h('span', { class: 'nacts', onpointerdown: stop, onmousedown: (e) => { if (editing) e.preventDefault(); } }, acts));
  if (v.hasKids) {
    // Buttons beside the node: collapse or expand with a count, and filter only this branch (▽, showing matches/total
    // while active)
    const f = v.bfilter;
    el.append(h('span', { class: 'nctl', onpointerdown: stop },
      h('button', { class: 'toggle' + (v.collapsed ? ' closed' : ''), title: v.collapsed ? localized('Expand branch ({count} hidden) · Space', { count: v.hidden }) : localized('Collapse branch · Space'), onclick: (e) => { e.stopPropagation(); toggleCollapse(n.id); } }, v.collapsed ? '＋' + v.hidden : '−'),
      h('button', { class: 'bfilter' + (f ? ' on' : ''), title: f ? localized('Branch filter: {filter} ({matched} of {total} match). Click or press / to edit.', { filter: filterLabel(f), matched: v.sub.matched, total: v.sub.total }) : localized('Filter descendants by tags · /'), onclick: (e) => quick(e, n.id, openBranchFilter) }, funnel(), f ? h('b', {}, `${v.sub.matched}/${v.sub.total}`) : null)));
  }
  // Pinned text and notes scroll inside when over the limit. app/clipscroll.js avoids the blur of native scrolling.
  if (tp) {
    // Size of pinned full text, stored per node in style.textW and style.textH. Drag the lower-right handle to change
    // it, or double-click to use the size on the Display tab.
    const t = el.querySelector(':scope > .text');
    if (st.textW) { t.style.width = st.textW + 'px'; el.style.maxWidth = 'none'; }
    if (st.textH) { t.style.height = st.textH + 'px'; t.style.maxHeight = 'none'; }
    clipScroll(t);
    resizeGrip(t, { zoom: () => vp().zoom, title: localized('Drag to resize pinned text. Double-click to reset.'),
      onEnd: (w, hh) => act('update_node', { id: n.id, style: { textW: parseInt(w, 10), textH: parseInt(hh, 10) } }),
      onReset: () => act('update_node', { id: n.id, style: { textW: null, textH: null } }) });
  }
  const pinNote = el.querySelector(':scope > .npin');
  if (pinNote) clipScroll(pinNote);
  return el;
}

const stop = (e) => e.stopPropagation();

// ---------- Linked images (app/imageview.js) ----------
/** Show an image in a large view. ← and → move through the image links visible in the map and select each node. */
function viewImage(n) {
  const list = [...pos.values()].filter((v) => v.node.link && linkIsImage(v.node.link)).map((v) => ({ link: v.node.link, title: v.node.text, id: v.node.id }));
  if (!(S.ui.selection || []).includes(n.id)) select([n.id]);
  openImageViewer(n.link, { title: n.text, list: list.some((x) => x.id === n.id) ? list : null, onMove: (it) => it.id && select([it.id]) });
}
/**
 * Mark of an image link (🖼). Web images use an ordinary link that can be dragged to a browser. Local images use a
 * button.
 */
function imageMark(n, ds) {
  const local = isLocalLink(n.link), link = local ? cleanLink(n.link) : n.link;
  const title = localized('{value1}\nClick to enlarge the image. Use ← and → to browse. {value2}{value3}', { value1: (link), value2: (local ? localized('Ctrl+click to open in the default app. Right-click to show the containing folder or copy the path.') : localized('Ctrl+click to open in a new tab')), value3: (n.linkPinned ? '' : localized('\nUse 📌 Pin image in the right panel to show the image on the map.')) });
  const onclick = (e) => {
    e.stopPropagation();
    if (e.ctrlKey || e.metaKey || e.shiftKey) { if (local) { e.preventDefault(); openLocalLink(link, { title: n.text }); } return; } // Web images keep the browser's own behavior (new tab)
    e.preventDefault(); viewImage(n);
  };
  const el = local
    ? h('span', { class: 'mark nlink nfile nimgl', role: 'button', title: ds.imgHover ? '' : title, onpointerdown: stop, onmousedown: stop, onclick }, '🖼')
    : h('a', { class: 'mark nlink nimgl', href: webLink(n.link), target: '_blank', rel: 'noopener', draggable: 'true', title: ds.imgHover ? '' : title, onpointerdown: stop, onmousedown: stop, onclick }, '🖼');
  if (ds.imgHover) attachHoverPreview(el, link); // When the setting to show a preview on hover is on
  return el;
}
/** Combine redraws into one, for example when frame sizes change. */
let renderQueued = false;
function scheduleRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => { renderQueued = false; render(); });
}

// ---------- Plugin frames, drawn later ----------
// Creating a node first places an empty box of the expected size. Visible frames are then drawn one by one, so heavy
// drawing does not freeze the screen.
// Results are kept per "plugin:frame kind|key|width" and reused when unchanged, even if the node is rebuilt.
// If the drawn size differs from the box, remember it and lay out again after a short wait. The next box then has the
// right size.
// Discard a drawing if its node was rebuilt or changed meanwhile, and stop one that takes too long (signal).
// Width: EMBED_TAG.width (px) on the node is passed to the plugin as opts.width in render and size.
// A resizable frame has a handle at its lower right that sets this tag when released. Double-click removes the tag.
const EMBED_TIMEOUT = 15000;
const EMBED_W = EMBED_TAG.width, EMBED_W_OLD = LEGACY_EMBED_TAG.width, EMBED_W_MIN = 80, EMBED_W_MAX = 2000; // Also read the earlier tag name
const embedResults = new Map(); // Fingerprint to { el, w, h }: finished drawings
const embedSizes = new Map();   // Fingerprint to { w, h }: drawn size, used for the next box
const embedFailed = new Map();  // Fingerprint to error text: failed drawings. Click to retry.
const remember = (m, k, val, max) => { m.delete(k); m.set(k, val); if (m.size > max) m.delete(m.keys().next().value); };
// Finished drawings are moved to the new frame, not copied, because a copy would lose diagrams inside a shadow DOM.
// If one render uses the same drawing twice, the second is drawn again. embedClaimed holds the fingerprints already
// moved in this render.
let embedClaimed = new Set();
// Drawings with an iframe to move into their rebuilt node: [new place, drawing]. Taking an iframe out of the page loads
// it again and loses its state, such as a playing video. moveBefore keeps it, but only between places on the page.
let embedMoves = [];
const movesAlive = (el) => typeof el.moveBefore === 'function' && el.isConnected && !!el.querySelector('iframe');
/** EMBED_TAG.width of the node in px, or null. */
const embedWidthOf = (n) => { const w = Number(n.meta?.attrs?.[EMBED_W] ?? n.meta?.attrs?.[EMBED_W_OLD]); return Number.isFinite(w) && w > 0 ? Math.max(EMBED_W_MIN, Math.min(EMBED_W_MAX, Math.round(w))) : null; };
/** Frames to place on the node: [{ def, ck (fingerprint), size, width }]. */
function embedInfo(n) {
  const out = [];
  for (const def of embeds) {
    try {
      if (!def.match(n)) continue;
      const width = embedWidthOf(n);
      const ck = def.plugin + ':' + def.id + '|' + String(def.key(n)) + '|w' + (width || '');
      const r = embedResults.get(ck);
      const size = r ? { w: r.w, h: r.h } : embedSizes.get(ck) || def.size?.(n, { width }) || { w: width || 240, h: 120 };
      out.push({ def, ck, width, size: { w: Math.max(8, Math.round(size.w)), h: Math.max(8, Math.round(size.h)) } });
    } catch (err) { pluginErrors.report(def.plugin, err); }
  }
  return out;
}
const embedQueue = [];
let embedRunning = false, embedIO = null;
/** Replace the contents of a frame, keeping its resize handle. */
const setEmbedContent = (box, el) => { box._content.replaceChildren(el); };
function embedBox(n, e) {
  const fail = embedFailed.get(e.ck);
  const content = h('div', { class: 'nembed-content' });
  const box = h('div', { class: 'nembed' + (fail ? ' err' : ''), 'data-embed': e.def.plugin + ':' + e.def.id, style: { width: e.size.w + 'px', height: e.size.h + 'px' } }, content);
  box._content = content;
  if (e.def.resizable && !fail) box.append(embedGrip(n, e, box));
  if (fail) {
    box.title = localized('Click to redraw');
    content.append(h('span', {}, localized('Could not render: ') + fail));
    box.onclick = (ev) => { ev.stopPropagation(); embedFailed.delete(e.ck); rebuildAll = true; scheduleRender(); };
    return box;
  }
  const r = embedResults.get(e.ck);
  if (r && !embedClaimed.has(e.ck)) { embedClaimed.add(e.ck); if (movesAlive(r.el)) embedMoves.push([content, r.el]); else { content.append(r.el); refreshClipScrolls(r.el); } return box; } // Move the earlier drawing here and restore its scroll markers
  box.classList.add('wait');
  content.append(h('span', { class: 'nembed-wait' }, localized('Drawing…')));
  box._embed = { n, e };
  if (!embedIO && host) embedIO = new IntersectionObserver(onEmbedVisible, { root: host, rootMargin: '300px' });
  embedIO?.observe(box);
  return box;
}
/**
 * Lower-right handle: drag to change the width, saved in EMBED_TAG.width on release (can be undone). Double-click
 * restores the original size.
 * Options of a plugin frame (api.embed):
 * Default (diagrams): scale the contents while dragging, and draw again at the new width on release.
 * reflow: true (text): wrap at the new width while dragging, by resizing the data-reflow element.
 * heightTag: 'tag name' (with reflow): a diagonal drag also sets the height, which becomes the maximum height of the
 * data-reflow element and is saved in that tag.
 */
const EMBED_H_MIN = 60, EMBED_H_MAX = 3000;
function embedGrip(n, e, box) {
  const reflow = !!e.def.reflow, hTag = reflow ? e.def.heightTag || null : null;
  const g = h('span', { class: 'nembed-grip', title: localized('Drag to change the {value1}. This updates the tag “{value2}”{value3}. Press Ctrl+Z to undo, or double-click to reset.', { value1: (hTag ? localized('width and height') : localized('width')), value2: tagPath(EMBED_W), value3: (hTag ? localized(' and “{value}”', { value: tagPath(hTag) }) : '') }) });
  g.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0) return;
    ev.stopPropagation(); ev.preventDefault();
    const z = vp().zoom || 1, x0 = ev.clientX, y0 = ev.clientY, w0 = box.offsetWidth, h0 = box.offsetHeight;
    const clampW = (w) => Math.max(EMBED_W_MIN, Math.min(EMBED_W_MAX, Math.round(w)));
    const clampH = (v) => Math.max(EMBED_H_MIN, Math.min(EMBED_H_MAX, Math.round(v)));
    const inner = box._content, flow = reflow ? inner.querySelector('[data-reflow]') : null;
    const orig = flow ? { width: flow.style.width, height: flow.style.height, maxHeight: flow.style.maxHeight } : null; // Restore if released without moving
    let w = w0, hh = h0;
    g.setPointerCapture(ev.pointerId);
    box.classList.add('resizing');
    const move = (m) => {
      w = clampW(w0 + (m.clientX - x0) / z);
      if (flow) { // Wrap at the new width. Height follows the contents, or becomes a maximum with scrolling when it is also being changed.
        flow.style.width = w + 'px';
        if (hTag) { hh = clampH(h0 + (m.clientY - y0) / z); flow.style.maxHeight = hh + 'px'; flow.style.height = hh + 'px'; }
        box.style.width = w + 'px'; box.style.height = 'auto';
      } else {
        box.style.width = w + 'px'; box.style.height = Math.round(h0 * w / w0) + 'px';
        inner.style.transform = `scale(${w / w0})`; // Only scale until release, then draw at the new width
      }
    };
    const up = () => {
      g.removeEventListener('pointermove', move); g.removeEventListener('pointerup', up); g.removeEventListener('pointercancel', up);
      box.classList.remove('resizing');
      const wChanged = Math.abs(w - w0) > 3, hChanged = !!hTag && Math.abs(hh - h0) > 3;
      if (wChanged || hChanged) act('set_meta', { id: n.id, attrs: { [EMBED_W]: w, ...(hChanged ? { [hTag]: hh } : {}), ...(n.meta?.attrs?.[EMBED_W_OLD] !== undefined ? { [EMBED_W_OLD]: null } : {}) } }); // Save width and height together, so that one undo restores both
      else { inner.style.transform = ''; if (flow) Object.assign(flow.style, orig); box.style.width = w0 + 'px'; box.style.height = h0 + 'px'; }
    };
    g.addEventListener('pointermove', move); g.addEventListener('pointerup', up); g.addEventListener('pointercancel', up);
  });
  g.addEventListener('click', (ev) => ev.stopPropagation());
  g.addEventListener('dblclick', (ev) => {
    ev.stopPropagation();
    const resetH = hTag && n.meta?.attrs?.[hTag] !== undefined;
    if (embedWidthOf(n) || resetH) act('set_meta', { id: n.id, attrs: { [EMBED_W]: null, [EMBED_W_OLD]: null, ...(resetH ? { [hTag]: null } : {}) } });
  });
  return g;
}
/** Queue frames for drawing when they become visible. */
function onEmbedVisible(entries) {
  for (const en of entries) {
    if (!en.isIntersecting) continue;
    embedIO.unobserve(en.target);
    if (en.target._embed && !embedQueue.includes(en.target)) embedQueue.push(en.target);
  }
  runEmbeds();
}
async function runEmbeds() {
  if (embedRunning) return;
  embedRunning = true;
  try {
    while (embedQueue.length) {
      const box = embedQueue.shift();
      const job = box._embed;
      if (!job || !box.isConnected) continue; // The node was rebuilt
      const { n, e } = job;
      const done = embedResults.get(e.ck);
      if (done && !done.el.isConnected) { setEmbedContent(box, done.el); refreshClipScrolls(done.el); box.classList.remove('wait'); box._embed = null; continue; }
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(localizedError(localized('Drawing timed out'))), EMBED_TIMEOUT);
      const out = h('div', { class: 'nembed-body' });
      const t0 = performance.now();
      try {
        const aborted = new Promise((_, rej) => ac.signal.addEventListener('abort', () => rej(ac.signal.reason || localizedError(localized('Drawing canceled')))));
        await Promise.race([Promise.resolve().then(() => e.def.render(n, out, { signal: ac.signal, width: e.width })), aborted]);
        perfAdd('embed.render', performance.now() - t0);
        // Finished: put the drawing in its frame and measure it. If the frame is gone after a rebuild, measure it
        // offscreen and only remember the result.
        const live = box.isConnected;
        const holder = live ? box._content : document.body.appendChild(h('div', { style: { position: 'absolute', visibility: 'hidden', left: '-99999px', top: '0' } }));
        holder.replaceChildren(out);
        const w = Math.ceil(out.offsetWidth), hh = Math.ceil(out.offsetHeight);
        if (!live) { holder.remove(); out.remove(); }
        remember(embedResults, e.ck, { el: out, w, h: hh }, 300);
        remember(embedSizes, e.ck, { w, h: hh }, 2000);
        if (live) {
          box.classList.remove('wait'); box._embed = null;
          if (Math.abs(w - e.size.w) > 2 || Math.abs(hh - e.size.h) > 2) { box.style.width = w + 'px'; box.style.height = hh + 'px'; relayoutSoon(); }
        } else relayoutSoon();
      } catch (err) {
        remember(embedFailed, e.ck, err?.message || String(err), 500);
        pluginErrors.report(e.def.plugin, err);
        if (box.isConnected) { box.classList.remove('wait'); box.classList.add('err'); setEmbedContent(box, h('span', {}, localized('Could not render: ') + (err?.message || err))); }
      } finally { clearTimeout(timer); }
      await new Promise((r) => setTimeout(r, 0)); // Let the screen respond after each drawing
    }
  } finally { embedRunning = false; }
}
/** Frame sizes changed: lay out once after a short wait, combining several finished drawings. */
let relayoutTimer = null;
function relayoutSoon() { clearTimeout(relayoutTimer); relayoutTimer = setTimeout(() => scheduleRender(), 150); }
/** Pin button for full text, shown on pinned nodes and on the node with its full text open. */
function pinButton(id, pinned) {
  return h('button', { class: 'nexp ntpin' + (pinned ? ' on' : ''), title: pinned ? localized('Full text pinned. Click to unpin.') : localized('Pin the full text so it stays visible on the map. Click elsewhere to close the preview.'),
    onpointerdown: (e) => { e.stopPropagation(); if (editing) e.preventDefault(); },
    onclick: (e) => { e.stopPropagation(); if (editing) document.activeElement?.blur(); act('update_node', { id, textPinned: !pinned }); } }, '📌');
}
const funnel = () => { const s = svgEl('svg', { viewBox: '0 0 12 12', width: 10, height: 10 }); s.append(svgEl('path', { d: 'M1 1.5h10L7.2 6.3v4L4.8 9.2V6.3z', fill: 'currentColor' })); return s; };
function quick(e, id, opener) {
  e.stopPropagation();
  if (!(S.ui.selection || []).includes(id)) select([id]);
  opener(e.currentTarget.closest('.node'));
}

// ---------- Shortened long text and full text ----------
// Text beyond the line limit (ui.display.clampLines) ends with "…", and the node gets a "…" button.
// Full text opens only that node in front without changing the layout. Text beyond the size limit scrolls, and the
// lower-right corner can be dragged.
// Clicking elsewhere or selecting another node returns to the short form.
let expandedId = null;
const expandSize = new Map(); // Sizes set by dragging the corner, kept across redraws while the full text is open

// The button goes at the right end of the row below the text, like tags, instead of over the text.
// A line-break element after the text moves tags, marks, and buttons to the next row. Icons stay on the row of the
// text.
function markClamped(v) {
  v.el.classList.add('clamped');
  v.el.querySelector('.text').after(h('span', { class: 'nbreak' }));
  v.el.append(pinButton(v.node.id, false)); // Visible only while the full text is open (CSS)
  v.el.append(h('button', { class: 'nexp', title: localized('Show full text. Click elsewhere to return to the preview.'),
    // Do not take focus during text editing. Save the edit on click, then return to the short form.
    onpointerdown: (e) => { e.stopPropagation(); if (editing) e.preventDefault(); },
    onclick: (e) => {
      e.stopPropagation();
      if (expandedId === v.node.id) { if (editing) document.activeElement?.blur(); /* Save the edit, if any */ collapseExpanded(); }
      else { if (!(S.ui.selection || []).includes(v.node.id)) select([v.node.id]); expandNode(v.node.id); }
    } }, '…'));
  attachTextPeek(v.el.lastElementChild, v.node.id); // Hover to see more of the text (app/clamp.js)
}
function expandNode(id) {
  hideTextPeek();
  if (expandedId && expandedId !== id) collapseExpanded();
  const v = pos.get(id);
  if (!v || !v.el.classList.contains('clamped')) return;
  expandedId = id;
  applyExpand(v);
  // If the expanded node goes off screen, move the viewport to show it, with priority to its upper left
  const r = v.el.getBoundingClientRect(), hr = host.getBoundingClientRect(), cur = vp();
  let dx = 0, dy = 0;
  if (r.right > hr.right - 12) dx = hr.right - 12 - r.right;
  if (r.left + dx < hr.left + 12) dx = hr.left + 12 - r.left;
  if (r.bottom > hr.bottom - 12) dy = hr.bottom - 12 - r.bottom;
  if (r.top + dy < hr.top + 12) dy = hr.top + 12 - r.top;
  if (dx || dy) setViewport({ zoom: cur.zoom, x: cur.x + dx, y: cur.y + dy });
}
function applyExpand(v) {
  const el = v.el, t = el.querySelector('.text'), ds = displaySettings();
  // Width in the short form. Full text and editing are never narrower, so the width does not jump.
  // The node can be wider than its text, so use the inner width of the node without padding.
  const ncs = getComputedStyle(el);
  const shownW = Math.max(t.offsetWidth, Math.floor(el.clientWidth - parseFloat(ncs.paddingLeft) - parseFloat(ncs.paddingRight)));
  el.classList.add('expanded');
  t.classList.remove('clamp');
  const b = el.querySelector('.nexp:not(.ntpin)');
  if (b) { b.textContent = '⤡'; b.title = localized('Show preview'); }
  const saved = expandSize.get(v.node.id);
  if (saved) { t.style.width = saved.w; t.style.height = saved.h; }
  else {
    // Find the size that fits all text within the limit, then remove the limit so that the corner can be dragged
    // freely.
    // The width is the larger of the full-text width on the Display tab and the width in the short form.
    Object.assign(t.style, { width: 'max-content', maxWidth: Math.max(ds.expandWidth, shownW) + 'px', maxHeight: ds.expandHeight + 'px' });
    const w = Math.max(t.offsetWidth, shownW);
    t.style.width = w + 'px'; // Set the width before measuring the height. A narrower width would give a wrong height.
    const hh = t.offsetHeight;
    Object.assign(t.style, { height: hh + 'px' });
  }
  Object.assign(t.style, { maxWidth: 'none', maxHeight: 'none' });
  // Do not expand toward the parent: branches to the left keep their right edge, and vertical layouts keep their
  // center.
  // This avoids covering the root and the line to the parent. Dragging the corner extends to the lower right.
  const dir = v.dir || 'right', nw = el.offsetWidth;
  el.style.left = (dir === 'left' ? v.x + v.w - nw : dir === 'down' || dir.startsWith('center') ? v.x + v.w / 2 - nw / 2 : v.x) + 'px';
  // In full text, dragging selects text, scrolls, or resizes, and the wheel scrolls. The map does not move or zoom.
  t.onpointerdown = (e) => e.stopPropagation();
  t.onwheel = (e) => e.stopPropagation();
  clipScroll(t); // Scroll the full text without blur too (app/clipscroll.js)
  // Lower-right handle, the same as on frames (app/resizegrip.js). The size lasts until the full text closes.
  t._rsOff?.(); t._rsOff = resizeGrip(t, { zoom: () => vp().zoom, title: localized('Drag to resize the full text'), onEnd: (w, hh) => expandSize.set(v.node.id, { w, h: hh }) });
  document.addEventListener('pointerdown', onAwayExpanded, true);
}
function collapseExpanded() {
  const v = expandedId && pos.get(expandedId);
  expandedId = null;
  expandSize.clear();
  document.removeEventListener('pointerdown', onAwayExpanded, true);
  if (!v) return;
  const t = v.el.querySelector('.text');
  v.el.classList.remove('expanded');
  v.el.style.left = v.x + 'px';
  t._rsOff?.(); t._rsOff = null;
  t.removeAttribute('style'); t.onpointerdown = t.onwheel = null;
  // Pinned while expanded: the node is already redrawn as pinned full text, so keep its scrolling and do not return
  // to the short form
  if (v.el.classList.contains('text-pinned')) return;
  unclipScroll(t);
  if (displaySettings().clampLines > 0) t.classList.add('clamp');
  t.scrollTop = 0;
  const b = v.el.querySelector('.nexp:not(.ntpin)');
  if (b) { b.textContent = '…'; b.title = localized('Show full text. Click elsewhere to return to the preview.'); }
}
function onAwayExpanded(e) {
  if (!expandedId) return;
  if (e.target.closest?.(`.node[data-id="${expandedId}"]`)) return;
  if (editing) return; // Stay open until text editing ends
  collapseExpanded();
}
function rememberExpandSize() {
  const t = expandedId && pos.get(expandedId)?.el.querySelector('.text');
  if (t && t.style.width) expandSize.set(expandedId, { w: t.style.width, h: t.style.height });
}

// ---------- Redraw only changed nodes ----------
// nodeKey is a fingerprint of everything that affects how a node looks. If it is unchanged, reuse the element and its
// measured size.
// It covers the node contents (S.nodeSigs in app/core.js), depth, branch color, filter result (dim, highlight),
// number of children, collapsed state,
// branch filter counts, system tags, calculated values, loading state of pinned images, and decoration fingerprints
// (key of decorate).
// Changes that affect the whole map rebuild every node: display settings, theme, tag definitions, display rules,
// groups, plugins, and analysis.
// A decoration without a key also forces a full rebuild every time (plugins/README.md).
let lastLinesHtml = null; // Last drawn lines, groups, and relations. Not replaced if unchanged.
let elCache = new Map(), elCacheKey = null, rebuildAll = false, branchRules = false; // branchRules: some display rules apply only inside a branch, so the fingerprint includes the ancestors
function mapGlobalKey({ edgeOpacity, family, familyTint, awayOpacity, ...ds }) { // These do not affect the nodes themselves (drawEdges and updateSelection always use the current values)
  return JSON.stringify([ds, currentTheme(), S.ui.map, S.doc.schema, S.doc.settings, (S.doc.groups || []).filter((g) => g.kind === 'set'), decorators.map((d) => d.plugin + ':' + d.id + ':' + (d.where || 'bar')), embeds.map((d) => d.plugin + ':' + d.id), chipFilters.map((d) => d.plugin + ':' + d.id), nodeButtons.map((d) => d.plugin + ':' + d.id), S.ui.analysis || null, S.ui.selFilter || null]);
}
const ancestors = (id) => { let s = ''; for (let p = S.index.get(id)?.parent; p; p = S.index.get(p.id)?.parent) s += p.id + '>'; return s; };
function nodeKey(v, color) {
  const n = v.node, id = n.id, calc = calcMap();
  if (v.group) return JSON.stringify([n.text, v.group, v.depth, color, v.collapsed, v.hidden, S.ui.sort?.levels]);
  const img = (v.embeds || []).map((e) => e.ck + '@' + e.size.w + 'x' + e.size.h + (embedFailed.has(e.ck) ? '!' : '')).join(';'); // Fingerprints and sizes of plugin frames
  let deco = '';
  for (const d of decorators) { try { deco += '\u0001' + d.key(n, v); } catch (err) { pluginErrors.report(d.plugin, err); return null; } }
  return [S.nodeSigs?.get(id) ?? JSON.stringify({ ...n, children: undefined }), v.depth, color, v.dim ? 1 : 0, v.hit ? 1 : 0, v.hitColor || '', v.hasKids ? 1 : 0, v.collapsed ? 1 : 0, v.hidden || 0,
    v.bfilter ? JSON.stringify(v.bfilter) + v.sub.matched + '/' + v.sub.total : '', JSON.stringify(S.sys?.get(id) || null),
    JSON.stringify(calc.get(id) || null), JSON.stringify(calc.errors?.get(id) || null), n.link && service('markdownLink')?.kind(n), img, deco, branchRules ? ancestors(id) : ''].join('\u0002');
}

function render() {
  if (!host || !S.doc) return;
  if (editing) return; // Rendering runs again when editing ends
  if (!host.clientWidth) { needFit = needFit || !vroot; return; }
  const t0 = performance.now();
  vroot = visibleTree();
  const tTree = performance.now();
  rememberExpandSize();
  chipMs = 0; decoMs = 0;
  pos = new Map();
  const ds = displaySettings();
  // Write map-wide style values only when they change. Setting even the same value makes the browser recalculate
  // every node.
  const setVar = (k, v) => { if (host.style.getPropertyValue(k) !== v) host.style.setProperty(k, v); };
  const delVar = (k) => { if (host.style.getPropertyValue(k)) host.style.removeProperty(k); };
  setVar('--node-w', ds.nodeWidth + 'px');
  setVar('--clamp', String(ds.clampLines));
  setVar('--exp-h', ds.expandHeight + 'px');
  setVar('--exp-w', ds.expandWidth + 'px'); // Maximum width of nodes with pinned full text
  setVar('--img-w', (Math.max(40, +ds.imgWidth || 240)) + 'px'); // Nodes with a pinned image can grow to the image width
  // Strength of node borders and left color bars (--border-a and --bar-a in app/style.css)
  const pct = (v, d) => Math.max(0, Math.min(100, Number.isFinite(+v) ? +v : d)) + '%';
  setVar('--border-a', pct(ds.borderOpacity, 100));
  setVar('--bar-a', pct(ds.barOpacity, 100));
  // Node background: opacity, tint of the branch color, and color of main branches (--bg-a, --tint, and --d1-tint in
  // app/style.css)
  setVar('--bg-a', pct(ds.nodeBgOpacity, 100));
  setVar('--tint', pct(ds.nodeTint, 0));
  setVar('--d1-tint', pct(ds.d1Tint, 14));
  setVar('--root-tint', pct(ds.rootTint, 100)); // Color strength of the root node
  // Outline of selected nodes: color, strength, and width (--sel-c, --sel-a, and --sel-w in app/style.css)
  if (ds.selColor) setVar('--sel-c', ds.selColor); else delVar('--sel-c');
  setVar('--sel-a', pct(ds.selOpacity, 45));
  setVar('--sel-w', Math.max(1, Math.min(10, Number.isFinite(+ds.selWidth) ? +ds.selWidth : 3)) + 'px');
  setVar('--away-a', pct(ds.awayOpacity, 30)); // Nodes outside focus
  // Background and dot colors: theme colors (--theme-map-bg and --theme-map-dot) unless set on the Display tab
  if (ds.bgColor) setVar('--map-bg', ds.bgColor); else delVar('--map-bg');
  if (ds.dotColor) setVar('--map-dot', ds.dotColor); else delVar('--map-dot');
  host.classList.toggle('no-dots', ds.dots === false);
  embedClaimed = new Set(); embedMoves = [];
  const gkey = mapGlobalKey(ds);
  branchRules = showRules(S.doc).some((r) => r.branch && !r.off);
  if (gkey !== elCacheKey || rebuildAll) { elCache = new Map(); elCacheKey = gkey; rebuildAll = false; }
  const reuse = decorators.every((d) => typeof d.key === 'function'); // Reuse nodes only if every decoration provides a fingerprint
  const frag = document.createDocumentFragment(), fresh = [], keepEls = new Set();
  // While arranged, nodes keep the color of their original branch, and groups use the color of their value (gray if
  // none is set)
  const structured = structOn();
  (function build(v, color) {
    const id = v.node.id;
    v.embeds = embeds.length && !v.group ? embedInfo(v.node) : [];
    const k = reuse && id !== expandedId ? nodeKey(v, color) : null; // Always rebuild the node whose full text is open
    const c = k !== null ? elCache.get(id) : null;
    if (c && c.key === k) {
      v.el = c.el; v.w = c.w; v.h = c.h;
    } else { v.el = nodeEl(v, color); fresh.push(v); frag.append(v.el); }
    v.key = k;
    keepEls.add(v.el);
    v.color = v.node.style?.color || color;
    pos.set(id, v);
    v.children.forEach((c2, i) => { c2.parent = v; build(c2, structured ? structColor(c2) : v.depth === 0 ? (c2.node.style?.color || PALETTE[branchIndex(c2.node, i) % PALETTE.length]) : v.color); });
  })(vroot, '#334155');
  const tMake = performance.now();
  if (embedMoves.length) { // Place the rebuilt nodes first, while the old ones still hold the drawings
    canvas.append(frag);
    for (const [place, el] of embedMoves) { try { place.moveBefore(el, null); } catch { place.append(el); } refreshClipScrolls(el); }
    embedMoves = [];
  }
  // Remove old elements of deleted and rebuilt nodes. Check only direct children of the canvas, since diagrams in
  // frames also contain elements named "node".
  for (const el of canvas.querySelectorAll(':scope > .node')) if (!keepEls.has(el)) el.remove();
  const tRemove = performance.now();
  canvas.append(frag);
  const tBuild = performance.now();
  perfAdd('build.make', tMake - tTree); perfAdd('build.chips', chipMs); perfAdd('build.remove', tRemove - tMake); perfAdd('build.append', tBuild - tRemove);
  perfAdd('nodes.fresh', fresh.length); // Number of rebuilt nodes (a count, not ms)
  // Add the "…" button to rebuilt nodes with shortened text. Read all sizes before writing, to reduce layout work.
  if (ds.clampLines > 0) {
    const cut = fresh.filter((v) => { if (v.node.textPinned) return false; const t = v.el.querySelector('.text'); return t.scrollHeight > t.clientHeight + 2; });
    for (const v of cut) markClamped(v);
  }
  for (const v of fresh) { v.w = v.el.offsetWidth; v.h = v.el.offsetHeight; } // Reused nodes keep their measured size
  const next = new Map();
  for (const v of pos.values()) if (v.key !== null) next.set(v.node.id, { key: v.key, el: v.el, w: v.w, h: v.h });
  elCache = next;
  const tMeasure = performance.now();
  const layout = layouts.get(S.ui.layout) || layouts.get('mindmap');
  layout.run(vroot, { gapX: ds.gapX, gapY: ds.gapY, gapFamily: ds.gapFamily }); // Node spacing from the display settings
  // Write positions and line directions only when they change. Otherwise the browser repaints every node.
  for (const v of pos.values()) {
    const l = v.x + 'px', t = v.y + 'px', want = 'dir-' + (v.dir || 'right'), cl = v.el.classList;
    if (v.el.style.left !== l) v.el.style.left = l;
    if (v.el.style.top !== t) v.el.style.top = t;
    if (!cl.contains(want)) { for (const c of [...cl]) if (c.startsWith('dir-')) cl.remove(c); cl.add(want); }
  }
  const tLayout = performance.now();
  // Lines, groups, and relations are drawn in a hidden container inside the map, needed to measure relation labels.
  // Replace the visible one only if different. Lines span the whole map, so replacing them repaints all of it, which
  // is slow on large maps.
  const live = svg;
  svg = svgEl('svg', { class: 'edges', width: 1, height: 1, style: 'visibility:hidden' });
  canvas.append(svg);
  try { drawGroups(); drawEdges(); drawRelations(); }
  finally {
    layoutCache = null; // The layout changed. The list for the overview is rebuilt on request.
    const drawn = svg; svg = live;
    const html = drawn.innerHTML;
    if (html !== lastLinesHtml) { live.replaceChildren(...drawn.childNodes); lastLinesHtml = html; perfAdd('lines.changed', 1); } else perfAdd('lines.changed', 0);
    drawn.remove();
  }
  updateSelection();
  emit('map-layout'); // Finished. The fast overview, among others, reads the layout with layoutSnapshot().
  const tLines = performance.now();
  perfAdd('map.tree', tTree - t0); perfAdd('map.build', tBuild - tTree); perfAdd('map.measure', tMeasure - tBuild);
  perfAdd('map.layout', tLayout - tMeasure); perfAdd('map.lines', tLines - tLayout); perfAdd('map.render', tLines - t0);
  // Keep the full text open after a redraw, or close it if the node is no longer selected
  if (expandedId) { const v = pos.get(expandedId); if (v && v.el.classList.contains('clamped') && (S.ui.selection || []).includes(expandedId)) applyExpand(v); else collapseExpanded(); }
  // Filtering or collapsing can leave the viewport outside its limits. Move it back so that the contents stay on the
  // screen.
  const cur = vp(), ok = clampViewport(cur);
  if (Math.abs(ok.x - cur.x) > 0.5 || Math.abs(ok.y - cur.y) > 0.5) setViewport(ok); else applyViewport();
  if (needFit) fit();
  if (pendingCmd) { const c = pendingCmd; pendingCmd = null; runCmd(c); }
  host.dataset.stats = JSON.stringify(vroot.stats);
}

/**
 * Color number of a node placed directly under the root. Nodes raised by the matches-only filter keep the color of
 * their original main branch.
 */
function branchIndex(node, i) {
  let k = topIndex(node);
  if (k >= 0) return k;
  for (let id = node.id, p; (p = S.index.get(id)?.parent); id = p.id) { k = topIndex(p); if (k >= 0) return k; }
  return i;
}

/** Strength of connecting lines (ui.display.edgeOpacity, 85% by default), 0 to 1 */
const edgeAlpha = () => { const eo = displaySettings().edgeOpacity; return Math.max(0, Math.min(100, Number.isFinite(+eo) ? +eo : 85)) / 100; };
/**
 * Lines from the parents to the nodes of list. Lines with the same color, width, and strength become one path, since
 * many paths slow the browser. Lines dimmed by a filter fade in proportion.
 */
function edgeLines(list, a, extraWidth = 0) {
  const g = svgEl('g', { class: 'links' });
  const groups = new Map();
  for (const v of list) {
    if (!v.parent) continue;
    const p = v.parent;
    let d;
    if (v.dir === 'down') {
      const x1 = p.x + p.w / 2, y1 = p.y + p.h, x2 = v.x + v.w / 2, y2 = v.y, my = (y1 + y2) / 2;
      d = `M${x1},${y1} C${x1},${my} ${x2},${my} ${x2},${y2}`;
    } else {
      const left = v.dir === 'left';
      const x1 = left ? p.x : p.x + p.w, y1 = p.y + p.h / 2, x2 = left ? v.x + v.w : v.x, y2 = v.y + v.h / 2, mx = (x1 + x2) / 2;
      d = `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`;
    }
    const w = (v.depth === 1 ? 2.5 : 1.6) + extraWidth, k = v.color + '|' + w + '|' + (v.dim ? 1 : 0);
    const e = groups.get(k);
    if (e) e.d.push(d); else groups.set(k, { d: [d], stroke: v.color, w, op: +(v.dim ? a * 0.3 : a).toFixed(3) });
  }
  for (const e of groups.values()) g.append(svgEl('path', { d: e.d.join(' '), stroke: e.stroke, 'stroke-width': e.w, fill: 'none', opacity: e.op }));
  return g;
}
const drawEdges = () => svg.append(edgeLines(pos.values(), edgeAlpha()));

function subtreeBox(v, box = { x1: Infinity, y1: Infinity, x2: -Infinity, y2: -Infinity }) {
  box.x1 = Math.min(box.x1, v.x); box.y1 = Math.min(box.y1, v.y);
  box.x2 = Math.max(box.x2, v.x + v.w); box.y2 = Math.max(box.y2, v.y + v.h);
  v.children.forEach((c) => subtreeBox(c, box));
  return box;
}

const structColor = (v) => (!v.group ? branchColor(v.node) : v.group.by.startsWith('attr:') && optionColor(v.group.by.slice(5), v.group.value)) || '#64748b';
function drawGroups() {
  const g = svgEl('g', { class: 'groups' });
  deco = { x1: Infinity, y1: Infinity, x2: -Infinity, y2: -Infinity };
  if (structOn()) { svg.append(g); return; } // While arranged, the original branches are gone, so boundaries are not drawn
  const grow = (x1, y1, x2, y2) => { deco.x1 = Math.min(deco.x1, x1); deco.y1 = Math.min(deco.y1, y1); deco.x2 = Math.max(deco.x2, x2); deco.y2 = Math.max(deco.y2, y2); };
  for (const grp of S.doc.groups || []) {
    if (grp.kind === 'set') continue;
    const members = grp.nodeIds.map((id) => pos.get(id)).filter(Boolean);
    if (!members.length) continue;
    const b = { x1: Infinity, y1: Infinity, x2: -Infinity, y2: -Infinity };
    members.forEach((m) => subtreeBox(m, b));
    const color = grp.color || '#f59e0b';
    const pick = () => select(grp.nodeIds.filter((id) => pos.has(id)));
    if (grp.kind === 'summary') {
      const dir = members[0].dir;
      let d, tx, ty, anchor = 'start';
      if (dir === 'down') { const y = b.y2 + 10; d = `M${b.x1},${y} q0,8 8,8 H${b.x2 - 8} q8,0 8,-8`; tx = (b.x1 + b.x2) / 2; ty = y + 26; anchor = 'middle'; }
      else if (dir === 'left') { const x = b.x1 - 10; d = `M${x},${b.y1} q-8,0 -8,8 V${b.y2 - 8} q0,8 8,8`; tx = x - 16; ty = (b.y1 + b.y2) / 2 + 5; anchor = 'end'; }
      else { const x = b.x2 + 10; d = `M${x},${b.y1} q8,0 8,8 V${b.y2 - 8} q0,8 -8,8`; tx = x + 16; ty = (b.y1 + b.y2) / 2 + 5; }
      g.append(svgEl('path', { d, stroke: color, 'stroke-width': 2, fill: 'none' }));
      const t = svgEl('text', { x: tx, y: ty, 'text-anchor': anchor, fill: color, class: 'glabel summary' });
      t.textContent = grp.name; groupLabel(t, grp, pick); g.append(t);
      const tw = grp.name.length * 13 + 24;
      if (dir === 'down') grow(b.x1, b.y1, b.x2, ty + 8); else if (dir === 'left') grow(tx - tw, b.y1, b.x2, b.y2); else grow(b.x1, b.y1, tx + tw, b.y2);
    } else {
      const pad = 9;
      g.append(svgEl('rect', { x: b.x1 - pad, y: b.y1 - pad, width: b.x2 - b.x1 + pad * 2, height: b.y2 - b.y1 + pad * 2, rx: 12, fill: color, 'fill-opacity': 0.08, stroke: color, 'stroke-dasharray': '6 4', 'stroke-width': 1.5 }));
      const t = svgEl('text', { x: b.x1 - pad + 8, y: b.y1 - pad - 5, fill: color, class: 'glabel' });
      t.textContent = grp.name; groupLabel(t, grp, pick); g.append(t);
      grow(b.x1 - pad, b.y1 - pad - 18, b.x2 + pad, b.y2 + pad);
    }
  }
  svg.append(g);
}

/** Group label: click to rename in place, right-click for a menu to select members, filter, or delete. */
function groupLabel(t, grp, pick) {
  t.dataset.gid = grp.id;
  const tip = svgEl('title'); tip.textContent = localized('Group “{value1}” ({value2})\nClick to rename or right-click for the menu', { value1: (grp.name), value2: (grp.nodeIds.length) }); t.append(tip);
  t.addEventListener('pointerdown', stop);
  t.addEventListener('click', (e) => { e.stopPropagation(); editGroupName(grp.id); });
  t.addEventListener('contextmenu', (e) => {
    e.preventDefault(); e.stopPropagation();
    const on = filterGroups(S.ui.filter).includes(grp.id);
    showMenu(e.clientX, e.clientY, [
      { label: localized('Rename'), run: () => editGroupName(grp.id) },
      { label: localized('Select members'), run: pick },
      { label: on ? localized('Clear this group filter') : localized('Filter by this group'), run: () => toggleGroupFilter(grp.id) },
      '-',
      { label: localized('Delete group (keep nodes)'), run: () => act('delete_group', { id: grp.id }) },
    ]);
  });
}

/** Edit with an input over the diagram, in canvas coordinates. align is the text alignment. */
function editOnCanvas({ x, y, align = 'center', value, placeholder, color, allowEmpty = true, onSave }) {
  canvas.querySelector('.canvas-edit')?.remove();
  // If the input (200px wide) goes off screen, move the viewport to show it
  const v = vp(), W = host.clientWidth, H = host.clientHeight, half = 110 * v.zoom;
  const sx = v.x + x * v.zoom, sy = v.y + y * v.zoom;
  const left = align === 'start' ? sx : align === 'end' ? sx - 2 * half : sx - half, right = left + 2 * half;
  let dx = 0, dy = 0;
  if (left < 10) dx = 10 - left; else if (right > W - 10) dx = W - 10 - right;
  if (sy < 30) dy = 30 - sy; else if (sy > H - 30) dy = H - 30 - sy;
  if (dx || dy) setViewport({ zoom: v.zoom, x: v.x + dx, y: v.y + dy });
  const shift = align === 'start' ? '0' : align === 'end' ? '-100%' : '-50%';
  const input = inlineInput({ value, placeholder, allowEmpty, className: 'canvas-edit', style: { left: x + 'px', top: y + 'px', transform: `translate(${shift}, -50%)`, textAlign: align === 'center' ? 'center' : 'left', ...(color ? { borderColor: color, color } : {}) }, onSave, onDone: (i) => { i.remove(); host.focus?.(); } });
  canvas.append(input);
  input.start();
}
function editGroupName(id) {
  const t = svg.querySelector(`.glabel[data-gid="${id}"]`);
  const grp = (S.doc.groups || []).find((g) => g.id === id);
  if (!t || !grp) return false;
  const map = S.ui.map;
  const bb = t.getBBox(), anchor = t.getAttribute('text-anchor') || 'start';
  const x = anchor === 'middle' ? bb.x + bb.width / 2 : anchor === 'end' ? bb.x + bb.width : bb.x;
  t.style.visibility = 'hidden'; // Hide the original text while editing, so that it does not overlap the input
  editOnCanvas({ x: x - (anchor === 'start' ? 4 : 0), y: bb.y + bb.height / 2, align: anchor === 'middle' ? 'center' : anchor, value: grp.name, placeholder: localized('Group name'), color: grp.color, allowEmpty: false,
    onSave: (name) => act('update_group', { map, id, name }) });
  canvas.querySelector('.canvas-edit').addEventListener('blur', () => { t.style.visibility = ''; });
  return true;
}
const relPos = new Map(); // Relation ID to label position, for editing in place right after creation

function drawRelations() {
  const rels = (S.doc.relations || []).filter((r) => pos.has(r.from) && pos.has(r.to));
  if (!rels.length) return;
  const g = svgEl('g', { class: 'relations' });
  const defs = svgEl('defs');
  defs.innerHTML = '<marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="context-stroke"/></marker>';
  g.append(defs);
  svg.append(g); // Must be in the document to measure the text
  for (const r of rels) {
    const a = pos.get(r.from), b = pos.get(r.to);
    const ax = a.x + a.w / 2, ay = a.y + a.h / 2, bx = b.x + b.w / 2, by = b.y + b.h / 2;
    // Start and end the line outside the node borders
    const edge = (n, cx, cy, tx, ty) => { const dx = tx - cx, dy = ty - cy; const s = Math.min((n.w / 2 + 4) / Math.abs(dx || 1e-6), (n.h / 2 + 4) / Math.abs(dy || 1e-6)); return [cx + dx * s, cy + dy * s]; };
    const [x1, y1] = edge(a, ax, ay, bx, by), [x2, y2] = edge(b, bx, by, ax, ay);
    const mx = (x1 + x2) / 2 - (y2 - y1) * 0.15, my = (y1 + y2) / 2 + (x2 - x1) * 0.15; // Control point of the curve
    const lx = (x1 + 2 * mx + x2) / 4, ly = (y1 + 2 * my + y2) / 4;                       // Midpoint of the curve, where the label goes
    relPos.set(r.id, { x: lx, y: ly });
    const color = r.color || '#64748b';
    const d = `M${x1},${y1} Q${mx},${my} ${x2},${y2}`;
    const text = (id) => S.index.get(id)?.node.text.replace(/\s+/g, ' ').slice(0, 20) || '';
    const grp = svgEl('g', { class: 'rel' });
    const title = svgEl('title');
    title.textContent = localized('Relationship: “{value1}” → “{value2}”{value3}\nClick the label to edit or the line for the menu', { value1: (text(r.from)), value2: (text(r.to)), value3: (r.label ? '　' + r.label : '') });
    grp.append(title,
      svgEl('path', { class: 'rel-line', d, stroke: color, 'stroke-width': 1.6, 'stroke-dasharray': '5 4', fill: 'none', 'marker-end': 'url(#arrow)' }),
      svgEl('path', { class: 'rel-hit', d, stroke: 'transparent', 'stroke-width': 14, fill: 'none' })); // Overlay a wide invisible line that is easier to grab
    g.append(grp);
    // The label is a white chip on the line, so it is clear which line it belongs to. Lines without a label show "+"
    // on hover.
    const t = svgEl('text', { x: lx, y: ly, 'text-anchor': 'middle', 'dominant-baseline': 'central', fill: color, class: 'rlabel' + (r.label ? '' : ' empty') });
    t.textContent = r.label || localized('+ Label');
    grp.append(t);
    const bb = t.getBBox();
    const plate = svgEl('rect', { class: 'rel-plate' + (r.label ? '' : ' empty'), x: bb.x - 6, y: bb.y - 2, width: bb.width + 12, height: bb.height + 4, rx: (bb.height + 4) / 2, fill: '#fff', stroke: color });
    grp.insertBefore(plate, t);
    const menu = (e) => {
      e.preventDefault(); e.stopPropagation();
      showMenu(e.clientX, e.clientY, [
        { label: localized('Edit label'), run: () => editRelation(r, lx, ly) },
        { label: localized('Reverse direction'), run: () => act('update_relation', { id: r.id, reverse: true }) },
        { label: localized('Select both nodes'), run: () => select([r.from, r.to]) },
        '-',
        { label: localized('Delete relationship'), run: () => act('delete_relation', { id: r.id }) },
      ]);
    };
    for (const el of [plate, t]) { el.addEventListener('pointerdown', stop); el.addEventListener('click', (e) => { e.stopPropagation(); editRelation(r, lx, ly); }); }
    const hit = grp.querySelector('.rel-hit');
    hit.addEventListener('pointerdown', stop);
    hit.addEventListener('click', menu);
    grp.addEventListener('contextmenu', menu);
  }
}

/** Edit a relation label in place. Enter saves, Esc cancels, and empty text removes the label. */
function editRelation(r, x, y) {
  const map = S.ui.map;
  editOnCanvas({ x, y, value: r.label || '', placeholder: localized('Label (optional)'), color: r.color, onSave: (v) => act('update_relation', { map, id: r.id, label: v }) });
}

// Start typing the name of a new group or relation in place (from actions.requestEdit)
on('edit-label', (req) => {
  if (req.done || !host || S.ui.view !== 'map' || !host.clientWidth) return;
  if (req.kind === 'group') req.done = editGroupName(req.id);
  else if (req.kind === 'relation') { const r = (S.doc.relations || []).find((x) => x.id === req.id), p = relPos.get(req.id); if (r && p) { editRelation(r, p.x, p.y); req.done = true; } }
});

/** Update everything that follows the selection, without rebuilding the map: outline, parent and siblings, dimming */
function updateSelection() {
  if (!host) return;
  const ids = S.ui.selection || [], sel = new Set(ids), keep = focusKeep(ids);
  const focused = pos.get(ids[ids.length - 1]), family = displaySettings().family !== false && focused?.parent ? focused : null;
  for (const v of pos.values()) {
    const cl = v.el.classList;
    cl.toggle('selected', sel.has(v.node.id));
    cl.toggle('away', !!keep && !keep.has(v));
    cl.toggle('fam-parent', v === family?.parent);
  }
  host.classList.toggle('focus-dim', !!keep);
  drawFamily(family, keep);
}

/**
 * Nodes that keep their strength while the others are dimmed (ui.focusDim, "Dim outside focus" in the Filter tab), or
 * null without dimming. 'family': ancestors, siblings, and descendants of the selected nodes. 'branch': their whole
 * branches from where the map first splits (a root with a single child does not count). Relationships are those on the screen, also while filtering or arranging.
 */
function focusKeep(ids) {
  const mode = S.ui.focusDim;
  if (mode !== 'family' && mode !== 'branch') return null;
  let trunk = vroot;
  while (trunk?.children.length === 1) trunk = trunk.children[0];
  const keep = new Set(), down = (v) => { keep.add(v); v.children.forEach(down); };
  for (const id of ids) {
    const v = pos.get(id);
    if (!v) continue;
    let top = v;
    if (mode === 'branch') { while (top.parent && top.parent !== trunk) top = top.parent; } // On the trunk itself, this keeps everything
    else v.parent?.children.forEach((c) => keep.add(c));
    down(top);
    for (let p = v.parent; p; p = p.parent) keep.add(p);
  }
  return keep.size ? keep : null;
}

/**
 * Layer below the lines: shaded area around the siblings of the focused node, stronger lines from the parent to them,
 * and with dimming, the lines that keep their strength. The frame of the parent is the class fam-parent.
 */
function drawFamily(focused, keep) {
  const parts = [], a = edgeAlpha();
  if (focused) {
    host.style.setProperty('--fam-c', focused.color);
    const sibs = focused.parent.children.filter((c) => c.dir === focused.dir); // On a two-sided map, only the same side
    const tint = Math.max(0, Math.min(100, +displaySettings().familyTint || 0)) / 100;
    if (sibs.length > 1 && tint) {
      const d = siblingArea(sibs);
      parts.push(svgEl('path', { class: 'fam-line', d, opacity: Math.min(1, tint * 4) }), svgEl('path', { class: 'fam-base', d }), svgEl('path', { class: 'fam-tint', d, opacity: tint }));
    }
    if (keep) parts.push(edgeLines(keep, a));
    if (a) parts.push(edgeLines(sibs, Math.max(a, 0.9), 1.4)); // Lines hidden with 0% stay hidden
  } else if (keep) parts.push(edgeLines(keep, a));
  famSvg.replaceChildren(...parts);
}
/**
 * Outline of the area around siblings: a box around each node, joined by boxes only as wide as both neighbors, so that
 * the area does not cover the children of narrow siblings. Distant siblings are joined by a narrow band on the side of
 * the parent instead of a large empty area.
 */
const FAR = 40, BAND = 14; // px
function siblingArea(sibs) {
  const { gapY, gapFamily } = displaySettings(), down = sibs[0].dir === 'down', across = Math.max(1, Math.min(5, (gapY + gapFamily) / 2 - 1)); // Do not reach nodes with other parents
  const px = down ? across : 6, py = down ? 6 : across, r = 6;
  const round = (x1, y1, x2, y2) => `M${x1 + r},${y1}H${x2 - r}a${r},${r} 0 0 1 ${r},${r}V${y2 - r}a${r},${r} 0 0 1 ${-r},${r}H${x1 + r}a${r},${r} 0 0 1 ${-r},${-r}V${y1 + r}a${r},${r} 0 0 1 ${r},${-r}z`;
  const list = [...sibs].sort((p, q) => (down ? p.x - q.x : p.y - q.y));
  return list.map((v, i) => {
    let d = round(v.x - px, v.y - py, v.x + v.w + px, v.y + v.h + py);
    const n = list[i + 1];
    if (n) {
      let [x1, x2] = down ? [v.x + v.w / 2, n.x + n.w / 2] : [Math.max(v.x, n.x) - px, Math.min(v.x + v.w, n.x + n.w) + px];
      let [y1, y2] = down ? [Math.max(v.y, n.y) - py, Math.min(v.y + v.h, n.y + n.h) + py] : [v.y + v.h / 2, n.y + n.h / 2];
      if ((down ? n.x - v.x - v.w : n.y - v.y - v.h) > FAR) { if (down) y2 = y1 + BAND; else if (v.dir === 'left') x1 = x2 - BAND; else x2 = x1 + BAND; }
      d += `M${x1},${y1}H${x2}V${y2}H${x1}z`;
    }
    return d;
  }).join('');
}

// ---------- Position and zoom ----------
export const MAP_MIN_ZOOM = 0.1, MAP_MAX_ZOOM = 99.9;
const vp = () => S.ui.viewport || { x: 0, y: 0, zoom: 1 };
let appliedZoom;
function applyViewport() {
  const v = vp();
  if (canvas) {
    canvas.style.transform = `translate(${v.x}px, ${v.y}px) scale(${v.zoom})`;
    updateBars(); editOverlay?.place();
  }
  if (v.zoom !== appliedZoom) {
    appliedZoom = v.zoom;
    emit('map-zoom', v.zoom);
  }
}

// ---------- Text editor, always at the normal text size ----------
// The map is scaled as a whole, so text edited inside a node would also be scaled and hard to read.
// Editing therefore uses a box outside the map (.map-edit), placed over the node text and never scaled. beginEdit in
// app/actions.js handles
// its keys (Enter, Esc, Tab), and _onEditEnd cleans up. The box follows the map when it moves (applyViewport).
let editOverlay = null;
function mountMapOverlay(id, v, { ov, hint, getAnchor, onCleanup, trackInput = true }) {
  const cur = () => pos.get(id)?.el || v.el;
  const meas = h('div', { class: 'map-edit-measure', 'aria-hidden': 'true' });
  function contentWidth() {
    const cs = getComputedStyle(ov);
    Object.assign(meas.style, { fontSize: cs.fontSize, fontFamily: cs.fontFamily, lineHeight: cs.lineHeight });
    meas.textContent = (ov.innerText || '').replace(/\n$/, '') || ' ';
    return meas.offsetWidth + parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight) + 18;
  }
  const place = () => {
    const el = cur();
    const { anchor, leftOffset = 0, topPref } = getAnchor(el);
    const ar = anchor.getBoundingClientRect();
    const ds = displaySettings(), fs = ds.editFontSize || 13, maxW = Math.max(320, ds.editMaxWidth || 900);
    const w = Math.round(Math.max(320, Math.min(innerWidth - 32, maxW, Math.max(el.offsetWidth * fs / 13, contentWidth()))));
    const sr = host.getBoundingClientRect(), M = 8, hintGap = 4;
    const width = Math.max(1, Math.min(w, sr.width - M * 2));
    ov.style.left = hint.style.left = Math.max(sr.left + M, Math.min(sr.right - width - M, ar.left + leftOffset)) + 'px';
    hint.style.maxWidth = width + 'px';
    const hintSpace = hint.offsetHeight + hintGap;
    ov.style.width = width + 'px';
    ov.style.maxHeight = Math.max(1, Math.min(innerHeight * 0.6, sr.height - hintSpace - M * 2)) + 'px';
    const oh = ov.offsetHeight;
    ov.style.top = Math.max(sr.top + M, Math.min(sr.bottom - oh - hintSpace - M, topPref(ar))) + 'px';
    hint.style.top = ov.getBoundingClientRect().bottom + hintGap + 'px';
  };
  const ro = new ResizeObserver(() => place());
  if (trackInput) ov.addEventListener('input', () => place());
  const me = {
    id, place,
    end: () => {
      onCleanup?.(cur());
      ov.remove(); hint.remove(); meas.remove(); ro.disconnect();
      if (editOverlay === me) editOverlay = null;
    },
  };
  ov._onEditEnd = me.end;
  ov.addEventListener('wheel', (e) => {
    e.stopPropagation();
    if (e.ctrlKey) { onWheel(e); return; }
    e.preventDefault();
    const { dx, dy } = wheelScroll(e, ov);
    ov.scrollLeft += dx; ov.scrollTop += dy;
  }, { passive: false });
  document.body.append(ov, hint, meas);
  ro.observe(ov);
  editOverlay = me;
  place();
  return me;
}
function mapEditElement(id) {
  const v = pos.get(id), src = v?.el.querySelector('.text'), n = S.index.get(id)?.node;
  if (!src || !n) return null;
  editOverlay?.end();
  const ov = h('div', { class: 'text map-edit', spellcheck: 'false' }, n.text);
  const hint = h('div', { class: 'map-edit-hint' });
  const me = mountMapOverlay(id, v, {
    ov, hint,
    getAnchor: (el) => {
      const t = el.querySelector('.text') || src;
      t.style.visibility = 'hidden'; // Hide the text underneath, so that it does not show twice
      return { anchor: t, leftOffset: -8, topPref: (ar) => ar.top - 6 };
    },
    onCleanup: (el) => { for (const t of [src, el.querySelector('.text')]) t?.style.removeProperty('visibility'); },
  });
  // Key hints below the box. The keys depend on whether the text is long (long text tag or line breaks), so beginEdit
  // switches them through _onLongMode.
  ov._onLongMode = (long, switched) => { // switched: a line break was just added and the text is now long
    const keys = keyHints(editKeyHints(long));
    if (long) keys.prepend(h('span', { class: 'tag mh-mode', style: { '--tc': tagColor(LONG_TAG) } }, LONG_TAG));
    hint.replaceChildren(...(long && switched ? [h('div', { class: 'mh-switched', role: 'status' }, localized('This is now long text because it has a line break. Save with '), h('kbd', {}, 'Ctrl+Enter'))] : []), keys);
    me.place();
  };
  return ov;
}
function mapNoteEditElement(id, { readOnly = false, onPinToggle, onCopy } = {}) {
  const v = pos.get(id), n = S.index.get(id)?.node;
  if (!v || !n) return null;
  editOverlay?.end();
  const ov = h('div', { class: 'text map-edit map-edit-note' + (readOnly ? ' readonly' : ''), spellcheck: 'false', tabindex: readOnly ? '-1' : null }, n.note || '');
  const hint = h('div', { class: 'map-edit-hint has-actions', 'data-keep-draft': '1' });
  const copyBtn = h('button', {
    class: 'mini', 'data-key': 'note-copy', 'data-keep-draft': '1',
    'aria-label': localized('Copy note'), title: localized('Copy the note to the clipboard'),
    onpointerdown: (e) => e.preventDefault(),
    onclick: () => onCopy?.(),
  }, localized('⧉ Copy'));
  const pinBtn = readOnly ? null : h('button', {
    class: 'mini pin-btn', 'data-key': 'note-pin', 'data-keep-draft': '1',
    title: localized('Pin the note to show it on the map. The layout adjusts to fit.'),
    onpointerdown: (e) => e.preventDefault(),
    onclick: () => onPinToggle?.(),
  }, localized('📌 Pin'));
  const actionsRow = h('div', { class: 'me-actions', 'data-keep-draft': '1' },
    h('span', { class: 'muted' }, localized('Note')),
    h('span', { class: 'grow' }),
    copyBtn, pinBtn);
  const keysBox = h('div', { class: 'me-keys' });
  hint.append(actionsRow, keysBox);
  ov._setPinUI = (pinned, hasText) => {
    copyBtn.disabled = !hasText;
    if (pinBtn) {
      pinBtn.textContent = pinned ? localized('📌 Pinned (unpin)') : localized('📌 Pin');
      pinBtn.classList.toggle('on', !!pinned);
    }
  };
  let me = null;
  const onAway = (e) => { if (!ov.contains(e.target) && !hint.contains(e.target)) me?.end(); };
  const onEsc = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); me?.end(); } };
  if (readOnly) {
    keysBox.replaceChildren(keyHints([[localized('Esc / click outside'), localized('Close')]]));
    ov._setPinUI(!!n.notePinned, !!(n.note || '').trim());
  } else {
    ov._onLongMode = (long, switched) => {
      const keys = keyHints(noteEditKeyHints(long));
      keysBox.replaceChildren(...(long && switched ? [h('div', { class: 'mh-switched', role: 'status' }, localized('The note now has a line break. Save with '), h('kbd', {}, 'Ctrl+Enter'))] : []), keys);
      me?.place();
    };
  }
  me = mountMapOverlay(id, v, {
    ov, hint, trackInput: !readOnly,
    getAnchor: (el) => {
      const npin = el.querySelector(':scope > .npin');
      if (npin) { npin.style.visibility = 'hidden'; return { anchor: npin, leftOffset: -8, topPref: (ar) => ar.top - 6 }; }
      return { anchor: el, leftOffset: 0, topPref: (ar) => ar.bottom + 4 };
    },
    onCleanup: (el) => {
      if (readOnly) {
        document.removeEventListener('pointerdown', onAway, true);
        ov.removeEventListener('keydown', onEsc);
      }
      el.querySelector(':scope > .npin')?.style.removeProperty('visibility');
      v.el.querySelector(':scope > .npin')?.style.removeProperty('visibility');
    },
  });
  if (readOnly) {
    document.addEventListener('pointerdown', onAway, true);
    ov.addEventListener('keydown', onEsc);
    ov.focus({ preventScroll: true });
  }
  return ov;
}
addEventListener('resize', () => editOverlay?.place());
let vpTimer = null;
export function setViewport(v, immediate) {
  S.ui.viewport = v; applyViewport();
  clearTimeout(vpTimer);
  vpTimer = setTimeout(() => setUI({ viewport: { x: Math.round(v.x), y: Math.round(v.y), zoom: +v.zoom.toFixed(3), map: S.ui.map } }), immediate ? 0 : 300);
}
// Viewport limits, so that the contents never leave the screen.
// Contents smaller than the screen stay fully visible. Larger contents always cover at least a third of the screen.
function contentBox() {
  const b = subtreeBox(vroot);
  if (deco && deco.x1 !== Infinity) { b.x1 = Math.min(b.x1, deco.x1); b.y1 = Math.min(b.y1, deco.y1); b.x2 = Math.max(b.x2, deco.x2); b.y2 = Math.max(b.y2, deco.y2); }
  return b;
}
/** Allowed range of the viewport position (x and y) at zoom z. */
function panRange(z) {
  const b = contentBox(), W = host.clientWidth, H = host.clientHeight;
  const kx = Math.min(W / 3, (b.x2 - b.x1) * z), ky = Math.min(H / 3, (b.y2 - b.y1) * z);
  return { W, H, x0: kx - b.x2 * z, x1: W - kx - b.x1 * z, y0: ky - b.y2 * z, y1: H - ky - b.y1 * z };
}
function clampViewport(v) {
  if (!vroot || !host.clientWidth) return v;
  const r = panRange(v.zoom), lim = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
  return { ...v, x: lim(v.x, r.x0, r.x1), y: lim(v.y, r.y0, r.y1) };
}

// ---------- Follow the mouse during a drag, and always clean up ----------
// Waiting only for pointerup is not enough: if the browser starts its own drag and drop (forbidden cursor), pointerup
// never arrives
// and the move mode stays on. So also finish on pointercancel, on switching windows, and on movement without a
// pressed button.
const BUTTON_MASK = { 0: 1, 1: 4, 2: 2 };
function followPointer(e, move, end) {
  const mask = BUTTON_MASK[e.button] || 1;
  let done = false;
  const onMove = (ev) => { if (!(ev.buttons & mask)) { finish(ev); return; } move(ev); };
  const finish = (ev) => {
    if (done) return;
    done = true;
    removeEventListener('pointermove', onMove); removeEventListener('pointerup', finish);
    removeEventListener('pointercancel', finish); removeEventListener('blur', finish);
    removeEventListener('dragstart', noDrag, true);
    end(ev?.type === 'pointerup' ? ev : null);
  };
  const noDrag = (ev) => ev.preventDefault();
  addEventListener('pointermove', onMove); addEventListener('pointerup', finish);
  addEventListener('pointercancel', finish); addEventListener('blur', finish);
  addEventListener('dragstart', noDrag, true);
}
/** Whether the pressed place is for selecting or entering text, where the browser's own behavior must stay. */
const nativeTarget = (t) => t?.closest?.('input, textarea, select, [contenteditable="true"], .canvas-edit, .editing, .node.expanded .text, .nlink'); // .nlink: a link, which the browser lets users drag to another window

// ---------- Custom scrollbars that show the current position (horizontal and vertical) ----------
// The wheel over the bottom bar moves sideways. Dragging the thumb or clicking the track also moves the map.
let bars = null;
function makeBars() {
  const mk = (axis, side) => {
    const thumb = h('div', { class: 'thumb' });
    const direction = axis === 'v' ? localized('vertically') : localized('horizontally');
    const gesture = side === 'bottom' ? localized('drag or scroll') : localized('drag');
    const lane = h('div', { class: `mscroll ${axis} ${side}`, title: localized('Use {value1} to move {value2}', { value1: (gesture), value2: (direction) }) }, thumb);
    lane.addEventListener('pointerdown', (e) => { e.stopPropagation(); e.preventDefault(); if (e.button === 0) barDrag(e, axis, lane, thumb); });
    lane.addEventListener('contextmenu', (e) => { e.stopPropagation(); e.preventDefault(); });
    lane.addEventListener('dblclick', (e) => e.stopPropagation());
    host.append(lane);
    return { axis, lane, thumb };
  };
  bars = [mk('v', 'left'), mk('v', 'right'), mk('h', 'top'), mk('h', 'bottom')];
}
function updateBars() {
  if (!bars || !vroot || !host.clientWidth) return;
  const v = vp(), r = panRange(v.zoom);
  for (const { axis, lane, thumb } of bars) {
    const vert = axis === 'v';
    const len = vert ? lane.clientHeight : lane.clientWidth;
    const view = vert ? r.H : r.W, lo = vert ? r.y0 : r.x0, hi = vert ? r.y1 : r.x1, cur = vert ? v.y : v.x;
    const span = Math.max(0, hi - lo);
    const size = Math.min(len, Math.max(24, len * view / (view + span)));
    const t = span ? Math.max(0, Math.min(1, (hi - cur) / span)) : 0;
    const off = t * (len - size);
    if (vert) { thumb.style.top = off + 'px'; thumb.style.height = size + 'px'; }
    else { thumb.style.left = off + 'px'; thumb.style.width = size + 'px'; }
    lane.info = { len, size, span, hi };
  }
}
function barDrag(e, axis, lane, thumb) {
  if (auto) stopAutoScroll();
  updateBars();
  const vert = axis === 'v', { len, size, span, hi } = lane.info;
  if (!span || len <= size) return;
  const p = (ev) => (vert ? ev.clientY : ev.clientX);
  const lr = lane.getBoundingClientRect(), tr = thumb.getBoundingClientRect();
  const start = vert ? lr.top : lr.left;
  // Dragging keeps the point where the thumb was grabbed. Clicking the track centers the thumb there.
  const grab = e.target === thumb ? p(e) - (vert ? tr.top : tr.left) : size / 2;
  const apply = (ev) => {
    const off = Math.max(0, Math.min(len - size, p(ev) - start - grab));
    const val = hi - (off / (len - size)) * span, v = vp();
    setViewport(vert ? { ...v, y: val } : { ...v, x: val });
  };
  if (e.target !== thumb) apply(e);
  lane.classList.add('dragging');
  followPointer(e, apply, () => lane.classList.remove('dragging'));
}
function fit() {
  if (!vroot || !host.clientWidth) { needFit = true; return; }
  needFit = false;
  const b = subtreeBox(vroot), W = host.clientWidth, H = host.clientHeight;
  if (deco && deco.x1 !== Infinity) { b.x1 = Math.min(b.x1, deco.x1); b.y1 = Math.min(b.y1, deco.y1); b.x2 = Math.max(b.x2, deco.x2); b.y2 = Math.max(b.y2, deco.y2); }
  const zoom = Math.max(MAP_MIN_ZOOM, Math.min(1.25, (W - 80) / (b.x2 - b.x1), (H - 80) / (b.y2 - b.y1)));
  setViewport({ zoom, x: W / 2 - ((b.x1 + b.x2) / 2) * zoom, y: H / 2 - ((b.y1 + b.y2) / 2) * zoom });
}
function focus(id) {
  const v = pos.get(id);
  if (!v) return;
  const z = vp().zoom;
  setViewport({ zoom: z, x: host.clientWidth / 2 - (v.x + v.w / 2) * z, y: host.clientHeight / 2 - (v.y + v.h / 2) * z });
}
function reveal(id, margin = 0) {
  const v = pos.get(id);
  if (!v) return;
  const r = v.el.getBoundingClientRect(), hr = host.getBoundingClientRect();
  if (r.left < hr.left + margin || r.right > hr.right - margin || r.top < hr.top + margin || r.bottom > hr.bottom - margin) focus(id);
}
/**
 * Run change, which moves the frame of the map (such as opening a side panel), and keep nodes at the same place on the
 * screen. If a visible selected node becomes hidden, move it into view
 */
function keepPlace(change) {
  if (S.ui.view !== 'map' || !vroot || !host?.clientWidth) { change(); return; }
  const inside = (id) => { const r = pos.get(id)?.el.getBoundingClientRect(), hr = host.getBoundingClientRect(); return !!r && r.right > hr.left && r.left < hr.right && r.bottom > hr.top && r.top < hr.bottom; };
  const a = host.getBoundingClientRect(), sel = S.ui.selection?.[0], seen = sel && inside(sel);
  change();
  const b = host.getBoundingClientRect(), v = vp();
  if (!host.clientWidth) return;
  setViewport(clampViewport({ ...v, x: v.x + a.left - b.left, y: v.y + a.top - b.top }), true);
  if (seen && !inside(sel)) reveal(sel, 20);
}
function runCmd(c) {
  if (S.ui.view !== 'map' || !host?.clientWidth) { pendingCmd = c; return; }
  if (c.name === 'fit') fit(); else if (c.name === 'focus') focus(c.id);
}
// Zoom changes from the header are centered on the view (or update the shared zoom while another view is active).
export function setMapZoom(zoom) {
  if (!Number.isFinite(zoom)) return;
  const v = vp(), nextZoom = Math.max(MAP_MIN_ZOOM, Math.min(MAP_MAX_ZOOM, zoom));
  if (nextZoom === v.zoom) return;
  if (S.ui.view === 'map' && host?.clientWidth) {
    setViewport(clampViewport(zoomViewportAt(v, nextZoom, host.clientWidth / 2, host.clientHeight / 2)));
  } else {
    setViewport({ ...v, zoom: nextZoom });
  }
}

function onWheel(e) {
  e.preventDefault();
  if (auto) { stopAutoScroll(); return; } // Turning the wheel ends autoscroll
  const horizontal = e.shiftKey || !!e.target.closest?.('.mscroll.h.bottom');
  setViewport(clampViewport(wheelViewport(e, host, vp(), MAP_MIN_ZOOM, MAP_MAX_ZOOM, horizontal, e.ctrlKey || !!backgroundPress)));
  backgroundPress?.zoom(e);
}

export function scrollMapVertically(e) {
  if (auto) { stopAutoScroll(); return; }
  const v = vp(), { dy } = wheelScroll(e, host);
  const { y } = clampViewport({ ...v, y: v.y - dy });
  if (y !== v.y) setViewport({ ...v, y });
}

// ---------- Autoscroll with the middle button ----------
// Press and release: continues until the next click or Esc. Press and move: ends on release.
// Speed rises steeply with the distance from the start point, and is zero close to it.
let auto = null;
const AUTO_DEAD = 10;        // Still area around the start point (px)
const AUTO_DRAG = 16;        // Moving farther than this while pressed ends autoscroll on release (px)
const autoSpeed = (d) => Math.min(8000, 0.6 * Math.pow(Math.max(0, d - AUTO_DEAD), 1.7)); // px per second
const AUTO_CURSORS = ['e-resize', 'se-resize', 's-resize', 'sw-resize', 'w-resize', 'nw-resize', 'n-resize', 'ne-resize'];
function startAutoScroll(e) {
  stopAutoScroll();
  const mark = h('div', { class: 'autoscroll-mark' });
  mark.innerHTML = '<svg viewBox="0 0 32 32" width="32" height="32"><circle cx="16" cy="16" r="14.5"/><path d="M16 4l4 5h-8zM16 28l4-5h-8zM4 16l5-4v8zM28 16l-5-4v8z"/><circle class="dot" cx="16" cy="16" r="2"/></svg>';
  mark.style.left = e.clientX + 'px'; mark.style.top = e.clientY + 'px';
  document.body.append(mark);
  host.classList.add('autoscrolling', 'panning');
  host.style.setProperty('--as-cursor', 'all-scroll');
  const a = auto = { ox: e.clientX, oy: e.clientY, mx: e.clientX, my: e.clientY, held: true, dragged: false, mark, last: performance.now(), raf: 0 };
  const swallow = (ev) => { ev.preventDefault(); ev.stopPropagation(); };
  a.move = (ev) => {
    a.mx = ev.clientX; a.my = ev.clientY;
    const dx = a.mx - a.ox, dy = a.my - a.oy, d = Math.hypot(dx, dy);
    if (a.held && d > AUTO_DRAG) a.dragged = true;
    host.style.setProperty('--as-cursor', d <= AUTO_DEAD ? 'all-scroll' : AUTO_CURSORS[(Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) + 8) % 8]);
  };
  a.up = (ev) => { if (ev.button !== 1) return; a.held = false; if (a.dragged) stopAutoScroll(); };
  a.down = (ev) => { // A click during autoscroll only ends it and does nothing else
    if (a.held) return;
    swallow(ev); stopAutoScroll();
    const once = (t) => { const f = (x) => { swallow(x); removeEventListener(t, f, true); }; addEventListener(t, f, true); setTimeout(() => removeEventListener(t, f, true), 600); };
    once('click'); once('auxclick'); if (ev.button === 2) once('contextmenu');
  };
  a.key = (ev) => { if (ev.key === 'Escape') { swallow(ev); stopAutoScroll(); } };
  a.stop = () => stopAutoScroll();
  addEventListener('pointermove', a.move, true);
  addEventListener('pointerup', a.up, true);
  addEventListener('pointerdown', a.down, true);
  addEventListener('keydown', a.key, true);
  addEventListener('blur', a.stop);
  const tick = (now) => {
    if (auto !== a) return;
    if (!host.isConnected || !host.clientWidth) { stopAutoScroll(); return; }
    const dt = Math.min(0.05, (now - a.last) / 1000); a.last = now;
    const dx = a.mx - a.ox, dy = a.my - a.oy, d = Math.hypot(dx, dy), sp = autoSpeed(d);
    if (sp > 0) { const v = vp(); setViewport(clampViewport({ zoom: v.zoom, x: v.x - (dx / d) * sp * dt, y: v.y - (dy / d) * sp * dt })); }
    a.raf = requestAnimationFrame(tick);
  };
  a.raf = requestAnimationFrame(tick);
}
function stopAutoScroll() {
  const a = auto;
  if (!a) return;
  auto = null;
  cancelAnimationFrame(a.raf);
  a.mark.remove();
  host.classList.remove('autoscrolling', 'panning');
  host.style.removeProperty('--as-cursor');
  removeEventListener('pointermove', a.move, true);
  removeEventListener('pointerup', a.up, true);
  removeEventListener('pointerdown', a.down, true);
  removeEventListener('keydown', a.key, true);
  removeEventListener('blur', a.stop);
}

// ---------- Mouse: pan, select, and drag to another parent ----------
function backgroundMenu(e) {
  showMenu(e.clientX, e.clientY, [{ label: localized('Fit the map'), run: fit }, ...(IS_VIEW ? [] : [{ label: localized('Add child to the root'), run: () => { select([S.doc.root.id]); addChild(); } }]), '-', panelMenuItem(e)]);
}

let backgroundPress = null, suppressMenu = false;

// Keep the hint outside the scaled canvas. Flip it at the edges so it never covers the pointer.
function wheelHint() {
  const icon = svgEl('svg', { width: 34, height: 30, viewBox: '0 0 34 30', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.7, 'stroke-linecap': 'round' });
  icon.append(svgEl('rect', { x: 1.5, y: 2, width: 17, height: 26, rx: 8.5 }),
    svgEl('path', { d: 'M10 2v4 M10 13v2 M2 15h16' }),
    svgEl('rect', { class: 'wheel', x: 7.5, y: 5, width: 5, height: 8, rx: 2.5, stroke: 'none' }),
    svgEl('path', { class: 'signs', d: 'M24 5h8 M28 1v8 M24 26h8 M28 12v10 M25 15l3-3 3 3 M25 19l3 3 3-3' }));
  const el = h('div', { class: 'map-wheel-hint', 'aria-hidden': 'true' }, icon);
  host.append(el);
  const bounds = host.getBoundingClientRect();
  const place = (ev) => {
    const x = ev.clientX - bounds.left, y = ev.clientY - bounds.top;
    el.style.left = x + 'px'; el.style.top = y + 'px';
    // Allow enough room for either the mouse icon or the percentage.
    const dx = x + 84 > bounds.width ? 'calc(-100% - 16px)' : '16px';
    const dy = y + 56 > bounds.height ? 'calc(-100% - 14px)' : '14px';
    el.style.transform = `translate(${dx}, ${dy})`;
  };
  return { el, place };
}

function followBackground(e, mode, move, end, onZoom) {
  const mouse = e.pointerType === 'mouse' && !e.target.closest('.node');
  const hint = mouse ? wheelHint() : null;
  const right = e.button === 2;
  let zoomed = false;
  if (mouse) {
    host.setPointerCapture(e.pointerId);
    hint.place(e);
    backgroundPress = { right, zoom(ev) {
      zoomed = true;
      hint.el.classList.add('zoom');
      hint.el.textContent = Math.round(vp().zoom * 1000) / 10 + '%';
      hint.place(ev);
      onZoom?.(ev);
    } };
  }
  host.classList.add(mode);
  followPointer(e, (ev) => {
    if (hint) hint.place(ev);
    move(ev);
  }, (up) => {
    host.classList.remove(mode);
    const earlyMenu = backgroundPress?.earlyMenu;
    if (mouse) {
      backgroundPress = null;
      hint.el.remove();
      if (host.hasPointerCapture(e.pointerId)) host.releasePointerCapture(e.pointerId);
    }
    const dragged = end(up, zoomed);
    if (right) {
      suppressMenu = !!up && !earlyMenu && (dragged || zoomed);
      if (earlyMenu && up && !dragged && !zoomed) backgroundMenu(up);
    }
  });
}

function onPointerDown(e) {
  suppressMenu = false;
  // Pressing the map moves keyboard input to it. mousedown is prevented, so focus must be moved here, or input would
  // stay
  // in the AI panel (terminal) used just before. Not during text editing or in input fields.
  // With a window open (tags, notes), keep focus in it, so that users can select another node and continue typing.
  if (!editing && !nativeTarget(e.target) && !document.activeElement?.closest?.('.popover, .modal, .win')) document.getElementById('stage')?.focus({ preventScroll: true });
  // Middle button: autoscroll. The browser's own autoscroll is suppressed.
  if (e.button === 1) {
    e.preventDefault();
    if (!editing && !e.target.closest('a, .canvas-edit')) startAutoScroll(e);
    return;
  }
  // Drag the background with the right button: select an area. Releasing without a drag opens the usual menu.
  if (e.button === 2 && !editing && !e.target.closest('.node, .nacts, .nctl, a, .canvas-edit') && !e.target.closest?.('.edges text, .edges .rel-hit, .edges .rel-plate')) {
    rubberBand(e);
    return;
  }
  if (e.button !== 0) return;
  // While editing: inside the edited text, leave the cursor and selection to the browser. Outside it, save the edit
  // and continue with the pressed place.
  if (editing) { if (editing.el.contains(e.target)) return; editing.finish?.(true, null, { moveFocus: false }); }
  const hitDom = e.target.closest('.node'), grp = hitDom && isGroupId(hitDom.dataset.id) ? hitDom : null; // Dragging a group moves the view, and clicking it selects its nodes
  const nodeDom = grp ? null : hitDom;
  if (e.target.closest('a')) return;
  const sx = e.clientX, sy = e.clientY;
  if (!nodeDom && (e.shiftKey || e.ctrlKey || e.metaKey)) { rubberBand(e); return; } // Shift and drag the background: select an area
  if (!nodeDom) { // Background: drag to pan, click to clear the selection
    let moved = false, x = sx, y = sy;
    followBackground(e, 'panning', (ev) => {
      if (!moved && Math.abs(ev.clientX - sx) + Math.abs(ev.clientY - sy) <= 3) return;
      moved = true;
      const v = vp();
      setViewport(clampViewport({ zoom: v.zoom, x: v.x + ev.clientX - x, y: v.y + ev.clientY - y }));
      x = ev.clientX; y = ev.clientY;
    }, (up, zoomed) => {
      if (!moved && !zoomed && up) select(grp ? pos.get(grp.dataset.id)?.group.ids || [] : []);
      return moved;
    });
    return;
  }
  const id = nodeDom.dataset.id;
  const cur = S.ui.selection || [];
  const mod = e.ctrlKey || e.metaKey || e.shiftKey;
  // Pressing one of several selected nodes does not change the selection yet. Dragging moves all of them, and
  // releasing without moving selects that one.
  const groupDrag = !mod && cur.length > 1 && cur.includes(id);
  if (mod) select(cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]);
  else if (!groupDrag && (!cur.includes(id) || cur.length > 1)) select([id]);
  // Pressing text and releasing without moving edits it with the cursor there. Pressing the border only selects, and
  // moving drags the node.
  const textEl = e.target.closest('.node > .text');
  const onText = !!textEl && !mod && !e.target.closest('.nacts, .nctl, .icons, .tags, .tags-peek, .cmark, .mark, .npin, .nimg, .nexp, .rs-grip, .cs-bar');
  const editOnClick = (up) => {
    if (!onText || !up || Math.abs(up.clientX - sx) + Math.abs(up.clientY - sy) >= 6) return false;
    const caret = caretOffsetAt(textEl, up.clientX, up.clientY); // Read the pressed text position before expanding shortened text
    if ((S.ui.selection || []).length !== 1 || S.ui.selection[0] !== id) select([id]);
    beginEdit(id, { caret });
    return true;
  };
  if (id === S.doc.root.id && !groupDrag) { if (onText) followPointer(e, () => {}, (up) => editOnClick(up)); return; } // The root node does not move. Clicking its text edits it.
  if (structOn()) { // While arranged, the order is temporary, so dragging does not change the parent
    let told = false;
    followPointer(e, (ev) => { if (!told && Math.abs(ev.clientX - sx) + Math.abs(ev.clientY - sy) > 12) { told = true; notify(localized('Nodes cannot be moved by dragging while arranged, to keep their original parents and children'), 'info'); } },
      (up) => { if (!editOnClick(up) && up && !told && groupDrag) select([id]); });
    return;
  }
  // Nodes to move: selected nodes that are not below another selected node, in map order, without the root. Their
  // descendants move with them.
  const moving = groupDrag ? selTops((S.ui.selection || []).map((x) => S.index.get(x)?.node).filter(Boolean)).map((n) => n.id).filter((x) => x !== S.doc.root.id) : [id];
  if (!moving.length) return;
  const movingDom = moving.map((x) => canvas.querySelector(`.node[data-id="${CSS.escape(x)}"]`)).filter(Boolean);
  let ghost = null, target = null;
  const clear = () => canvas.querySelectorAll('.drop-child,.drop-before,.drop-after').forEach((x) => x.classList.remove('drop-child', 'drop-before', 'drop-after'));
  const move = (ev) => {
    if (!ghost) {
      if (Math.abs(ev.clientX - sx) + Math.abs(ev.clientY - sy) < 6) return;
      ghost = nodeDom.cloneNode(true); ghost.classList.add('ghost'); ghost.style.left = ghost.style.top = '0'; document.body.append(ghost);
      if (moving.length > 1) ghost.append(h('span', { class: 'ghost-count' }, localized('Count: {value1}', { value1: (moving.length) }))); // Number of nodes moving together
      movingDom.forEach((x) => x.classList.add('dragging'));
    }
    ghost.style.transform = `translate(${ev.clientX + 10}px, ${ev.clientY + 10}px)`;
    clear(); target = null;
    const over = document.elementFromPoint(ev.clientX, ev.clientY)?.closest?.('.node');
    if (!over || movingDom.includes(over)) return;
    const tv = pos.get(over.dataset.id);
    for (let p = tv; p; p = p.parent) if (moving.includes(p.node.id)) return; // Not onto a moving node or its descendants
    const r = over.getBoundingClientRect();
    const vertical = tv.dir === 'down';
    const t = vertical ? (ev.clientX - r.left) / r.width : (ev.clientY - r.top) / r.height;
    const zone = tv.depth === 0 ? 'child' : t < 0.25 ? 'before' : t > 0.75 ? 'after' : 'child';
    over.classList.add('drop-' + zone);
    target = { id: tv.node.id, zone };
  };
  followPointer(e, move, (up) => {
    ghost?.remove(); movingDom.forEach((x) => x.classList.remove('dragging')); clear();
    if (!ghost && editOnClick(up)) return; // Text pressed and released without moving: edit it
    if (!ghost && up && groupDrag) { select([id]); return; } // Released without moving: select that node, like an ordinary click
    if (!target || !up) return; // Do nothing if the drag was interrupted
    const ops = moveOps(moving, target.id, target.zone);
    if (ops.length === 1) act('move_node', ops[0].args); else act('batch', { ops }); // One undo restores the whole move
  });
}
/**
 * List of move_node calls that move several nodes to the drop position in order.
 * The index of move_node refers to the siblings before the move, closing the gap within the same parent. Simulate the
 * order to choose each index.
 */
function moveOps(ids, targetId, zone) {
  const kids = new Map(), parentOf = new Map();
  const list = (pid) => { if (!kids.has(pid)) kids.set(pid, S.index.get(pid).node.children.map((c) => c.id)); return kids.get(pid); };
  const par = (x) => parentOf.get(x) ?? S.index.get(x).parent?.id;
  const dest = zone === 'child' ? targetId : S.index.get(targetId).parent.id;
  const ops = [];
  let prev = null;
  for (const x of ids) {
    const fl = list(par(x)), fi = fl.indexOf(x), tl = list(dest);
    const i = prev ? tl.indexOf(prev) + 1 : zone === 'child' ? tl.length : tl.indexOf(targetId) + (zone === 'after' ? 1 : 0);
    ops.push({ tool: 'move_node', args: { id: x, parentId: dest, index: i } });
    let j = fl === tl && fi < i ? i - 1 : i; // Close the gap as the server does
    fl.splice(fi, 1);
    j = Math.max(0, Math.min(tl.length, j));
    tl.splice(j, 0, x);
    parentOf.set(x, dest); prev = x;
  }
  return ops;
}

/**
 * Area selection: drag the background with Shift to select the nodes it touches.
 * With Ctrl (⌘ on Mac), add them to the selection. A click without a drag does nothing.
 */
function rubberBand(e) {
  const sx = e.clientX, sy = e.clientY, add = e.ctrlKey || e.metaKey;
  const base = add ? [...(S.ui.selection || [])] : [];
  // Anchor the first corner to the map. Compare in map coordinates so zooming never leaves stale screen rectangles.
  const bounds = host.getBoundingClientRect(), start = vp();
  const ax = (sx - bounds.left - start.x) / start.zoom, ay = (sy - bounds.top - start.y) / start.zoom;
  const nodes = [...pos.values()].filter((v) => !v.dim && !v.group);
  const box = h('div', { class: 'rubber' });
  let hits = [], moved = false, raf = 0, last = null;
  const update = () => {
    raf = 0;
    const { x, y, zoom } = vp(), left = bounds.left + x, top = bounds.top + y;
    const bx = (last.clientX - left) / zoom, by = (last.clientY - top) / zoom;
    const x1 = Math.min(ax, bx), x2 = Math.max(ax, bx), y1 = Math.min(ay, by), y2 = Math.max(ay, by);
    Object.assign(box.style, { left: left + x1 * zoom + 'px', top: top + y1 * zoom + 'px', width: (x2 - x1) * zoom + 'px', height: (y2 - y1) * zoom + 'px' });
    hits = nodes.filter((v) => {
      const hit = v.x + v.w > x1 && v.x < x2 && v.y + v.h > y1 && v.y < y2;
      v.el.classList.toggle('rubber-hit', hit);
      return hit;
    });
  };
  const move = (ev) => {
    if (!moved && Math.abs(ev.clientX - sx) + Math.abs(ev.clientY - sy) < 4) return;
    if (!moved) { moved = true; document.body.append(box); }
    last = ev;
    if (!raf) raf = requestAnimationFrame(update);
  };
  followBackground(e, 'selecting', move, (up) => {
    if (raf) { cancelAnimationFrame(raf); if (last) update(); }
    box.remove();
    for (const v of hits) v.el.classList.remove('rubber-hit');
    if (moved && up) select([...new Set([...base, ...hits.map((v) => v.node.id)])]);
    return moved;
  }, (ev) => { if (moved) move(ev); });
}

/** Groups (temporary nodes) cannot be selected, so use the first node inside. null if it is collapsed and has none */
function firstReal(v) {
  if (!v || !v.group) return v || null;
  for (const c of v.children) { const r = firstReal(c); if (r) return r; }
  return null;
}
// At the last sibling, go up to the parent and find the next branch on the same side.
function adjacentBranch(cur, along, sign) {
  for (let node = cur; node.parent; node = node.parent) {
    let adjacent = null, distance = Infinity;
    const origin = along(node);
    for (const sibling of node.parent.children) {
      if (sibling.dir !== node.dir || !firstReal(sibling)) continue;
      const gap = (along(sibling) - origin) * sign;
      if (gap > 0 && gap < distance) { adjacent = sibling; distance = gap; }
    }
    if (adjacent) return adjacent;
  }
  return null;
}

/**
 * Arrow keys follow the tree. In horizontal layouts, up and down go to siblings, and left and right to children or
 * the parent.
 * In vertical layouts (organization chart), up and down go to parent or children, and left and right to siblings.
 */
function navigate(key, extend, repeat = false) { // repeat: the key is held down, so saving the selection waits
  const cur = pos.get((S.ui.selection || []).slice(-1)[0]);
  if (!cur) { select([S.doc.root.id]); return; }
  const cx = (v) => v.x + v.w / 2, cy = (v) => v.y + v.h / 2;
  const vertical = (v) => v.dir === 'down' || v.dir === 'center-down';
  const kids = cur.children;
  const isVertical = cur.parent ? vertical(cur) : kids.some(vertical);
  const along = isVertical ? cx : cy;           // Coordinate along which siblings are arranged
  const [prevKey, nextKey] = isVertical ? ['left', 'right'] : ['up', 'down'];
  let target = null;
  const nearest = (list) => list.slice().sort((a, b) => Math.abs(along(a) - along(cur)) - Math.abs(along(b) - along(cur)))[0];

  if (key === prevKey || key === nextKey) {
    const sign = key === nextKey ? 1 : -1;
    if (!cur.parent) target = nearest(kids.filter((k) => (along(k) - along(cur)) * sign > 0)) || null;
    else {
      const branch = adjacentBranch(cur, along, sign);
      if (branch) {
        // Approach the current depth in the next branch. Among nodes at that depth, choose the closest on the screen.
        let level = [branch];
        while (level[0].depth < cur.depth) {
          const children = level.flatMap((v) => v.children);
          if (!children.length) break;
          level = children;
        }
        target = nearest(level.filter(firstReal));
      }
    }
  } else {
    // Direction from parent to child
    let toChild;
    if (isVertical) toChild = key === 'down';
    else if (!cur.parent) { // Root node: go to a branch in the pressed direction
      const side = kids.filter((k) => (key === 'right' ? k.dir !== 'left' : k.dir === 'left'));
      target = nearest(side) || null;
      toChild = null;
    } else toChild = (cur.dir === 'left') === (key === 'left');
    if (toChild === true) {
      if (cur.collapsed && cur.hasKids) { toggleCollapse(cur.node.id); return; } // Expand if collapsed
      target = nearest(kids) || null;
    } else if (toChild === false) target = cur.parent;
  }
  if (target?.group) { // Skip groups: toward the parent use the outer node, and otherwise a node inside
    if (target === cur.parent) while (target?.group) target = target.parent;
    else target = firstReal(target);
  }
  if (!target) return;
  select(extend ? [...S.ui.selection, target.node.id] : [target.node.id], { lazy: repeat });
  reveal(target.node.id, 20);
}

// ---------- Export as an image ----------
/**
 * Current layout of the map view: { nodes: [{ id, x, y, w, h, color, depth, dir, dim, parent (index of the parent, or
 * -1), text }] }.
 * Lets the fast overview and others work without reading map elements. 'map-layout' is emitted on every render, and
 * the same list is returned until then.
 */
let layoutCache = null;
export function layoutSnapshot() {
  if (layoutCache) return layoutCache;
  if (!pos?.size) return null;
  const idx = new Map();
  let i = 0;
  for (const id of pos.keys()) idx.set(id, i++);
  const nodes = [];
  for (const v of pos.values()) nodes.push({ id: v.node.id, x: v.x, y: v.y, w: v.w, h: v.h, color: v.color, depth: v.depth, dir: v.dir || 'right', dim: !!v.dim, parent: v.parent ? idx.get(v.parent.node.id) ?? -1 : -1, text: v.node.text });
  return (layoutCache = { nodes });
}
export function exportSVG() {
  if (!vroot) return '';
  const b = subtreeBox(vroot), pad = 40;
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const parts = [];
  const cs = (el, p) => getComputedStyle(el).getPropertyValue(p);
  for (const v of pos.values()) {
    const bg = cs(v.el, 'background-color'), bc = cs(v.el, 'border-left-color'), color = cs(v.el, 'color'), fs = parseFloat(cs(v.el, 'font-size')), fw = cs(v.el, 'font-weight');
    parts.push(`<rect x="${v.x}" y="${v.y}" width="${v.w}" height="${v.h}" rx="${parseFloat(cs(v.el, 'border-top-left-radius')) || 6}" fill="${bg}" stroke="${bc}" stroke-width="1.5"/>`);
    // Use the line breaks as shown on the screen
    const textEl = v.el.querySelector('.text');
    const range = document.createRange();
    const tn = textEl.firstChild;
    const er = v.el.getBoundingClientRect(), z = vp().zoom;
    if (tn && tn.nodeType === 3) {
      let line = '', lastTop = null, startX = 0, baseY = 0;
      const flush = () => { if (line.trim()) parts.push(`<text x="${v.x + startX}" y="${v.y + baseY}" font-size="${fs}" font-weight="${fw}" fill="${color}">${esc(line)}</text>`); };
      const tb = textEl.getBoundingClientRect(); // In the short form, export only the visible lines
      for (let i = 0; i < tn.length; i++) {
        range.setStart(tn, i); range.setEnd(tn, i + 1);
        const r = range.getClientRects()[0];
        if (!r) { continue; }
        if (r.top > tb.bottom - 2) { line = line.replace(/.$/, '…'); break; }
        if (lastTop === null || Math.abs(r.top - lastTop) > 2) { flush(); line = ''; lastTop = r.top; startX = (r.left - er.left) / z; baseY = (r.top - er.top) / z + fs * 0.9; }
        line += tn.data[i];
      }
      flush();
    }
  }
  const inner = svg.innerHTML;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${b.x1 - pad} ${b.y1 - pad} ${b.x2 - b.x1 + pad * 2} ${b.y2 - b.y1 + pad * 2}" width="${b.x2 - b.x1 + pad * 2}" height="${b.y2 - b.y1 + pad * 2}" font-family="'Yu Gothic UI','Meiryo',sans-serif"><rect x="${b.x1 - pad}" y="${b.y1 - pad}" width="100%" height="100%" fill="#ffffff"/><style>.glabel,.rlabel{font-size:12px;font-weight:600}</style>${inner}${parts.join('')}</svg>`;
}

let structShown = false;
on('ui', (patch) => {
  if (!host || S.ui.view !== 'map') return;
  const keys = Object.keys(patch || {});
  // Close the full text when its node is no longer selected
  if ('selection' in (patch || {}) && expandedId && !(S.ui.selection || []).includes(expandedId)) collapseExpanded();
  if (keys.length === 1 && keys[0] === 'selection') { updateSelection(); return; }
  if (keys.every((k) => k === 'viewport' || k === 'editing' || k === 'selection' || k === 'focusDim')) { applyViewport(); updateSelection(); return; }
  render();
  // When arranging starts or stops, show the whole map (changing only an element or scale keeps the view)
  if ('sort' in patch && structOn() !== structShown) { structShown = structOn(); if (!editing) fit(); return; }
  // After a filter change, center the selected node, or its nearest visible ancestor if it is hidden
  if (('filter' in patch || 'branchFilters' in patch || 'selFilter' in patch || 'branchFocus' in patch) && !editing) centerCurrent();
});
// Unsaved selection while a key is held down: only move the outline
on('locks', () => { if (host && S.ui.view === 'map') render(); });
on('sel-preview', () => {
  if (!host || S.ui.view !== 'map') return;
  if (expandedId && !(S.ui.selection || []).includes(expandedId)) collapseExpanded();
  updateSelection();
});
function centerCurrent() {
  const sel = S.ui.selection || [];
  const id = sel[sel.length - 1];
  if (!id || !vroot) return;
  if (pos.has(id)) { focus(id); return; }
  const path = (function find(n, trail) { if (n.id === id) return trail; for (const c of n.children || []) { const r = find(c, [...trail, n.id]); if (r) return r; } return null; })(S.doc.root, []);
  const up = path && [...path].reverse().find((p) => pos.has(p));
  if (up) focus(up);
}
on('cmd', runCmd);
on('launch', () => { rebuildAll = true; if (host && S.ui.view === 'map') render(); }); // When the settings for opening files change, redraw all link marks (▶️ or 📄)
on('ui', (p) => { if (p && 'map' in p) canvas?.querySelector('.canvas-edit')?.blur(); });

registerView({
  id: 'map', get name() { return localized('Map'); }, mount, render,
  // For direct text editing (called from beginEdit): open the full text of shortened nodes first, to edit with the
  // same width and wrapping
  textElement: (id) => mapEditElement(id), // Always edit in the box at the normal text size (mapEditElement above)
  noteElement: mapNoteEditElement,
  navigate, fit, reveal, keepPlace,
});

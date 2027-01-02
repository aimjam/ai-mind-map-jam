// Outline view: shows the nodes as a nested list (same data as the map)
import { S, on, structOn, select, visibleTree, registerView, h, fmtDate, attrChips, filterLabel, displaySettings, branchColor, decorationsFor, keyHints } from '/app/core.js';
import { openTagPicker, openBranchFilter } from '/app/pickers.js';
import { editing, beginEdit, beginEditNote, caretOffsetAt, toggleCollapse, nodeMenu, noteEditKeyHints } from '/app/actions.js';
import { clampClass, setClampVars, markClamped } from '/app/clamp.js';
import { createViewZoom } from '/app/viewzoom.js';
import { textFor } from '/shared/t.js';

const { t: localized } = textFor(import.meta.url);

let host, rows = [];
const viewZoom = createViewZoom(() => host, 'outline', (el) => {
  const list = el.querySelector(':scope > .outline');
  return list ? [list] : [];
});

function mount(el) {
  host = el;
  viewZoom.attach(host);
  host.addEventListener('click', (e) => {
    const noteBody = e.target.closest('.onote-body');
    if (noteBody) {
      if (editing?.el.contains(e.target)) return;
      const noteRow = noteBody.closest('.onote-row');
      const id = noteRow?.dataset.noteOf;
      if (!id) return;
      const caret = !getSelection()?.toString() ? caretOffsetAt(noteBody, e.clientX, e.clientY) : null;
      select([id]);
      requestAnimationFrame(() => beginEditNote(id, { caret }));
      return;
    }
    const row = e.target.closest('.orow');
    if (!row?.dataset.id || e.target.closest('.otoggle')) return;
    const id = row.dataset.id, cur = S.ui.selection || [];
    // A click on tags (including icon tags), comments, or ▽ opens their editor
    const quick = e.target.closest('.tag, .ofilter, .onote');
    if (quick) {
      if (!cur.includes(id)) select([id]);
      if (quick.matches('.tag')) openTagPicker(row, { focusKey: quick.dataset.key }); else if (quick.matches('.onote')) beginEditNote(id); else openBranchFilter(row);
      return;
    }
    if (e.ctrlKey || e.metaKey || e.shiftKey) { select(cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]); return; }
    if (editing?.el.contains(e.target)) return; // Inside the text being edited: ordinary text operations
    // Click on the text: edit with the cursor at that position (elsewhere in the row, a click only selects)
    const textEl = e.target.closest('.orow .text');
    const caret = textEl && !getSelection()?.toString() ? caretOffsetAt(textEl, e.clientX, e.clientY) : null;
    select([id]);
    if (textEl) requestAnimationFrame(() => beginEdit(id, { caret }));
  });
  host.addEventListener('dblclick', (e) => { const row = e.target.closest('.orow'); if (row?.dataset.id && !e.target.closest('.tag, .cmark, .ofilter, .onote, .otoggle')) beginEdit(row.dataset.id); });
  host.addEventListener('contextmenu', (e) => { const row = e.target.closest('.orow'); if (row?.dataset.id) nodeMenu(e, row.dataset.id); });
}

function render() {
  if (!host || !S.doc || editing) return;
  const root = visibleTree();
  rows = [];
  const sel = new Set(S.ui.selection || []);
  const list = h('div', { class: 'outline' });
  (function rec(v) {
    const n = v.node;
    if (v.group) { // Groups of an arrangement (headings that are not in the map data)
      list.append(h('div', { class: 'orow grp', style: { paddingLeft: 12 + v.depth * 22 + 'px' } },
        h('button', { class: 'otoggle', onclick: () => toggleCollapse(n.id) }, v.collapsed ? '▸' : '▾'),
        h('span', { class: 'text', title: localized('Click to select all nodes in this group'), onclick: () => select(v.group.ids) }, n.text), h('span', { class: 'ocount' }, `(${v.group.ids.length})`)));
      v.children.forEach(rec);
      return;
    }
    rows.push(n.id);
    const all = attrChips(n, 8), icons = all.filter((c) => c.classList.contains('icon-tag')), chips = all.filter((c) => !c.classList.contains('icon-tag')); // Icon tags come before the text
    const ds = displaySettings();
    const note = ds.notes !== false ? n.note : '';
    list.append(h('div', { class: `orow${sel.has(n.id) ? ' selected' : ''}${v.dim ? ' dim' : ''}${v.hit ? ' hit' : ''}`, 'data-id': n.id, style: { paddingLeft: 12 + v.depth * 22 + 'px', '--bc': branchColor(n), ...(v.hitColor ? { '--hl': v.hitColor } : {}) } }, // --bc: color band of the branch on the left (as in the table)
      v.hasKids ? h('button', { class: 'otoggle', onclick: () => toggleCollapse(n.id) }, v.collapsed ? '▸' : '▾') : h('span', { class: 'obullet' }, '•'),
      icons.length ? h('span', { class: 'oicons', title: localized('Icon tags (click to edit tags and attributes)') }, icons) : null,
      h('span', { class: 'text' + (n.textPinned ? '' : clampClass()), style: n.style?.color ? { borderBottom: `2px solid ${n.style.color}` } : null }, n.text),
      v.collapsed ? h('span', { class: 'ocount' }, `(${v.hidden})`) : null,
      v.hasKids && v.depth > 0 ? h('button', { class: 'ofilter' + (v.bfilter ? ' on' : ''), title: v.bfilter ? localized('Branch filter: {filter}. Click to edit or clear it.', { filter: filterLabel(v.bfilter) }) : localized('Filter this branch (/)') }, '▽', v.bfilter ? ` ${v.sub.matched}/${v.sub.total}` : '') : null,
      chips,
      decorationsFor('marks', n, v), // Plugin marks, such as 💬N for comments to AI (each mark handles its own clicks)
      note ? h('span', { class: 'ometa onote', title: localized('Note (click to edit):\n{note}', { note: n.note }) }, '📝') : null,
      h('span', { class: 'ometa right' }, fmtDate(n.meta.system.updatedAt)),
    ));
    if (note && (n.notePinned || ds.notesAll)) {
      list.append(h('div', {
        class: `onote-row${sel.has(n.id) ? ' selected' : ''}${v.dim ? ' dim' : ''}`,
        'data-note-of': n.id,
        style: { paddingLeft: 12 + v.depth * 22 + 22 + 'px', '--bc': branchColor(n) },
      }, h('span', {
        class: 'onote-body npin' + (n.notePinned ? '' : ' npin-all'),
        title: n.notePinned ? localized('Pinned note (click to edit)') : localized('Note (click to edit)'),
      }, n.note)));
    }
    v.children.forEach(rec);
  })(root);
  const top = host.scrollTop;
  viewZoom.syncRender(list);
  setClampVars(host);
  host.replaceChildren(list);
  markClamped(list, (t) => t.closest('.orow').dataset.id, (id) => { if (!(S.ui.selection || []).includes(id)) select([id]); });
  host.scrollTop = top;
}

/** When only the selection changed: update the color of the selected rows without rebuilding (fast even with many rows) */
function syncSelection() {
  if (!host) return;
  const sel = new Set(S.ui.selection || []);
  host.querySelectorAll('.orow.selected').forEach((r) => { if (!sel.has(r.dataset.id)) r.classList.remove('selected'); });
  host.querySelectorAll('.onote-row.selected').forEach((r) => { if (!sel.has(r.dataset.noteOf)) r.classList.remove('selected'); });
  for (const id of sel) {
    const esc = CSS.escape(id);
    host.querySelector(`.orow[data-id="${esc}"]`)?.classList.add('selected');
    host.querySelector(`.onote-row[data-note-of="${esc}"]`)?.classList.add('selected');
  }
}

/** Arrow keys. repeat: the key is held down, so confirm the selection later */
function navigate(dir, extend, repeat = false) {
  const cur = (S.ui.selection || []).slice(-1)[0];
  let i = rows.indexOf(cur);
  if (dir === 'up') i = Math.max(0, i - 1);
  else if (dir === 'down') i = Math.min(rows.length - 1, i + 1);
  else if (structOn()) i = Math.max(0, Math.min(rows.length - 1, i + (dir === 'right' ? 1 : -1))); // While arranged, move to the previous or next node in the displayed order
  else if (dir === 'left' || dir === 'right') {
    // Right: expand if collapsed, otherwise go to the first child. Left: collapse if expanded, otherwise go to the
    // parent
    const info = S.index.get(cur), n = info?.node;
    if (!n) return;
    if (dir === 'right') { if (n.children.length && n.collapsed) { toggleCollapse(cur); return; } if (!n.children.length) return; i = i + 1; }
    else { if (n.children.length && !n.collapsed && info.parent) { toggleCollapse(cur); return; } if (!info.parent) return; i = rows.indexOf(info.parent.id); }
  }
  if (i < 0) i = 0;
  select(extend ? [...S.ui.selection, rows[i]] : [rows[i]], { lazy: repeat });
  reveal(rows[i]);
}
function reveal(id) {
  host.querySelector(`.orow[data-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'nearest' });
}

// Screen state that does not affect the outline. If only this changed, do not rebuild (a new selection only changes
// colors)
const LIGHT = ['selection', 'viewport', 'leftOpen', 'leftTab', 'inspectorOpen', 'aiOpen', 'recentFilters'];
on('ui', (p) => {
  if (!host || S.ui.view !== 'outline') return;
  const keys = Object.keys(p || {});
  if (keys.length && keys.every((k) => LIGHT.includes(k))) { if (p && 'viewport' in p) viewZoom.apply(); syncSelection(); return; }
  render();
});
on('map-zoom', (z) => viewZoom.apply(z));
on('locks', () => { if (host && S.ui.view === 'outline') render(); });
on('sel-preview', () => { if (host && S.ui.view === 'outline') syncSelection(); }); // Provisional selection while a key is held down

function outlineNoteElement(id, { readOnly = false, onPinToggle, onCopy } = {}) {
  const esc = CSS.escape(id);
  const nodeRow = host.querySelector(`.orow[data-id="${esc}"]`);
  const n = S.index.get(id)?.node;
  if (!nodeRow || !n) return null;
  let noteRow = host.querySelector(`.onote-row[data-note-of="${esc}"]`);
  let isTemp = false;
  if (!noteRow) {
    isTemp = true;
    const padLeft = (parseFloat(nodeRow.style.paddingLeft) || 12) + 22;
    noteRow = h('div', {
      class: 'onote-row temp-note selected',
      'data-note-of': id,
      style: { paddingLeft: padLeft + 'px', '--bc': branchColor(n) },
    }, h('span', { class: 'onote-body npin' }, n.note || ''));
    nodeRow.after(noteRow);
  }
  const body = noteRow.querySelector('.onote-body');
  if (!body) return null;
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
  const keysBox = h('span', { class: 'me-keys' });
  const bar = h('div', { class: 'note-edit-bar', 'data-keep-draft': '1' }, copyBtn, pinBtn, keysBox);
  noteRow.append(bar);
  body._setPinUI = (pinned, hasText) => {
    copyBtn.disabled = !hasText;
    if (pinBtn) {
      pinBtn.textContent = pinned ? localized('📌 Pinned (unpin)') : localized('📌 Pin');
      pinBtn.classList.toggle('on', !!pinned);
    }
  };
  const cleanup = () => {
    if (readOnly) {
      document.removeEventListener('pointerdown', onAway, true);
      body.removeEventListener('keydown', onEsc);
    }
    bar.remove();
    if (isTemp) noteRow.remove();
    body._onEditEnd = null;
  };
  const onAway = (e) => { if (!noteRow.contains(e.target)) cleanup(); };
  const onEsc = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cleanup(); } };
  body._onEditEnd = cleanup;
  if (readOnly) {
    keysBox.replaceChildren(keyHints([[localized('Esc / click outside'), localized('Close')]]));
    body._setPinUI(!!n.notePinned, !!(n.note || '').trim());
    body.tabIndex = -1;
    document.addEventListener('pointerdown', onAway, true);
    body.addEventListener('keydown', onEsc);
    body.focus({ preventScroll: true });
  } else {
    body._onLongMode = (long, switched) => {
      const keys = keyHints(noteEditKeyHints(long));
      keysBox.replaceChildren(...(long && switched ? [h('div', { class: 'mh-switched', role: 'status' }, localized('The note now has a line break. Save with '), h('kbd', {}, 'Ctrl+Enter'))] : []), keys);
    };
  }
  noteRow.scrollIntoView({ block: 'nearest' });
  return body;
}

registerView({ id: 'outline', get name() { return localized('Outline'); }, mount, render, navigate, reveal, textElement: (id) => host.querySelector(`[data-id="${id}"] .text`), noteElement: outlineNoteElement });

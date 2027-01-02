// Table view: lists nodes one per row and edits their metadata in columns
// Look: grid lines, colored headings, and striped rows. The node column stays at the left and shows the level with
// branch colors and indentation, as in the map.
// Editable columns (tags) are white, automatic ones (parent, dates, system tags) gray.
// Use, as in spreadsheets: click to select a cell (thick border), then Enter, F2, typing, or a double-click edits it.
// Arrow keys and Tab move between cells. While editing, Enter saves and moves down, Tab saves and moves right, and
// Esc cancels.
// In columns of tags without values, a click on ☐ or ☑ (or Space) adds or removes the tag. Select values appear as
// colored chips. Delete clears a value.
// Columns: the columns button or a right-click on a heading shows or hides them (ui.display.tableHidden). Drag the
// right end of the node heading to change its width (ui.display.tableNodeWidth).
import { S, on, act, setSort, select, setUI, visibleList, registerView, h, fmtDate, actorLabel, allAttrKeys, calcMap, docStats, notify, displaySettings, branchColor, valueColor, isLiveFormula, attachInputAssists, systemLabel, systemDescription, tagValueText, tagPath, keyHints } from '/app/core.js';
import { openSelectMenu } from '/app/selectmenu.js';
import { openWindow, placeNear } from '/app/window.js';
import { editing, beginEdit, beginEditNote, caretOffsetAt, nodeMenu, showMenu, noteEditKeyHints } from '/app/actions.js';
import { oneLine, attrLeaf, isIconKey, attrValueText, parseAttrValue, SYSTEM_TAGS, isFormulaValue } from '/shared/model.js';
import { numField } from '/app/numfield.js';
import { blockEdit } from '/app/windows.js';
import { choiceField, choicesOf, isLongText, longTextPreview, openLongTextEditor } from '/app/valuefield.js';
import { clampClass, setClampVars, markClamped } from '/app/clamp.js';
import { clampCssZoom, createViewZoom } from '/app/viewzoom.js';
import { textFor } from '/shared/t.js';

const { t: localized, tn } = textFor(import.meta.url);

let host, order = [], cols = [], allCols = [];
let active = null; // Selected cell { id: node ID, col: column number }
const viewZoom = createViewZoom(() => host, 'table', (el) => el.querySelectorAll(':scope > .table-info, :scope > table.grid'));

function mount(el) {
  host = el;
  viewZoom.attach(host);
  host.addEventListener('contextmenu', (e) => { const tr = e.target.closest('tr[data-id]'); if (tr) nodeMenu(e, tr.dataset.id); });
}

/** Icon tags shown before the text (named with emoji, except those defined as always hidden). */
const iconsOf = (n) => Object.keys(n.meta.attrs).filter((k) => isIconKey(k) && S.doc.schema.attrs[k]?.show !== false).map(attrLeaf).join('');
// Text entered in a cell to an attribute value (empty = no tag, ✓ = a tag without a value)
const parseValue = (key, raw) => (raw.trim() === '' ? null : parseAttrValue(raw, S.doc.schema.attrs[key]));
/** Whether the column holds only tags without values: no defined type, and no node has a value. Changed with ☐ and ☑. */
const isFlagCol = (k) => !S.doc.schema.attrs[k]?.type && !docStats().values.has(k);
const attrSave = (id, k, v) => act('set_meta', { id, attrs: { [k]: v } });

// ---------- Editing cells ----------
/** Edit the cell. initial: the typed character that started the editing. */
function startEdit(td, initial = null) {
  if (blockEdit()) return;
  const id = td.closest('tr').dataset.id, c = cols[Number(td.dataset.col)], n = S.index.get(id)?.node;
  if (!n || !c) return;
  if (c.kind === 'text') { beginEdit(id); return; }
  if (c.kind === 'note') { beginEditNote(id, { initial, onDone: (why, shift) => { if (why === 'tab') move(0, shift ? -1 : 1); } }); return; }
  if (c.kind === 'ro') { notify(localized('Values in this column are calculated automatically.'), 'info'); return; }
  if (c.kind === 'flag') { toggleFlag(id, c.key); return; }
  if (td.querySelector('input, select')) return;
  const k = c.key, raw = n.meta.attrs[k], text = raw === undefined ? '' : raw === true ? '✓' : tagValueText(k, raw);
  td.classList.add('editing');
  // Edit select and boolean attributes with a list, saved on choosing. Esc or a click outside restores the value.
  // Edit long text (by type, or a value with line breaks) in a window with a large field.
  if (!isLiveFormula(raw) && isLongText(k, raw)) {
    td.classList.remove('editing');
    openLongTextEditor({ title: localized('{name} (long text)', { name: systemLabel(k) }), value: typeof raw === 'string' ? raw : '', onSave: (t) => attrSave(id, k, t === '' ? null : t), ai: { nodeId: id, key: k } });
    return;
  }
  const pick = choiceField(k, raw, (nv) => attrSave(id, k, nv), { emptyValue: null, emptyLabel: localized('— (None)') });
  if (pick) {
    td.replaceChildren(pick); pick.focus();
    if (pick.tagName === 'SELECT') openSelectMenu(pick); // Open it as the app's own list
    pick.addEventListener('keydown', (ev) => { ev.stopPropagation(); if (ev.key === 'Escape') render(); });
    pick.addEventListener('blur', () => render());
    return;
  }
  const input = attachInputAssists(h('input', { value: initial ?? text })); // A value that starts with "=" is a formula, with suggestions
  const def = S.doc.schema.attrs[k] || {};
  td.replaceChildren(['number', 'percent', 'bar'].includes(def.type) || typeof raw === 'number' ? numField(input, { def }) : input); // For numbers, ↑↓, the wheel, and ＋− change the value
  input.focus();
  if (initial == null) input.select(); else input.setSelectionRange(input.value.length, input.value.length);
  let done = false;
  const finish = (save, then) => {
    if (done) return; done = true;
    if (save && input.value !== text) attrSave(id, k, parseValue(k, input.value)); else render();
    then?.();
  };
  input.addEventListener('keydown', (ev) => {
    ev.stopPropagation();
    if (ev.isComposing || ev.keyCode === 229) return;
    if (ev.key === 'Enter') { ev.preventDefault(); finish(true, () => move(1, 0)); } // Save and move down
    else if (ev.key === 'Tab') { ev.preventDefault(); finish(true, () => move(0, ev.shiftKey ? -1 : 1)); } // Save and move right, or left with Shift
    else if (ev.key === 'Escape') { ev.preventDefault(); finish(false); }
  });
  input.addEventListener('blur', () => finish(true));
}
const toggleFlag = (id, k) => attrSave(id, k, S.index.get(id)?.node.meta.attrs[k] === undefined ? true : null);

// ---------- Selected cell ----------
const cellOf = (a) => (a ? host?.querySelector(`tr[data-id="${CSS.escape(a.id)}"] td[data-col="${a.col}"]`) : null);
function setActive(a, { scroll = true } = {}) {
  active = a;
  host?.querySelectorAll('td.active').forEach((x) => x.classList.remove('active'));
  const td = cellOf(a);
  if (td) { td.classList.add('active'); if (scroll) revealCell(td); }
}
/** Scroll the cell into view, clear of the fixed node column on the left and the heading at the top. */
function revealCell(td) {
  td.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  const hr = host.getBoundingClientRect(), r = td.getBoundingClientRect();
  // If it is under the fixed heading, scroll up by that much. At the first row, also show the information line of the
  // table.
  const head = host.querySelector('thead')?.getBoundingClientRect().bottom ?? hr.top;
  if (r.top < head) host.scrollTop -= head - r.top + 2;
  if (td.closest('tr') === host.querySelector('tbody tr')) host.scrollTop = 0;
  if (td.classList.contains('tcell-text')) return;
  // If it is under the fixed node column, scroll left by that much
  const pinned = host.querySelector('th.tcol')?.getBoundingClientRect().right ?? hr.left;
  if (r.left < pinned) host.scrollLeft -= pinned - r.left + 4;
}
/** Fit the selected cell to the current selection and columns, for example after its node was deleted. */
function fixActive(sel) {
  if (active && (!S.index.has(active.id) || active.col >= cols.length)) active = null;
  // If one node is selected and the cell is in another row, move to the same column in its row, for example after a
  // selection in the map
  if (active && sel.size === 1 && !sel.has(active.id)) active = { id: [...sel][0], col: active.col };
  if (active && !sel.has(active.id)) active = null;
}
/**
 * When only the selection changes, update the row color and thick border without rebuilding the table, which stays
 * fast with many rows.
 */
function syncSelection() {
  if (!host) return;
  const sel = new Set(S.ui.selection || []);
  host.querySelectorAll('tbody tr.selected').forEach((tr) => { if (!sel.has(tr.dataset.id)) tr.classList.remove('selected'); });
  for (const id of sel) host.querySelector(`tbody tr[data-id="${CSS.escape(id)}"]`)?.classList.add('selected');
  fixActive(sel);
  setActive(active, { scroll: false });
}
/**
 * Move the cell (dr: rows, dc: columns). Moving to another row selects its node. repeat: the key is held down, so
 * saving the selection waits.
 */
function move(dr, dc, repeat = false) {
  if (!active) return;
  const r = Math.max(0, Math.min(order.length - 1, order.indexOf(active.id) + dr));
  const c = Math.max(0, Math.min(cols.length - 1, active.col + dc));
  const id = order[r];
  if (!id) return;
  const next = { id, col: c };
  const rowChanged = id !== active.id || (S.ui.selection || []).length !== 1;
  active = next;
  // While the key is held down (repeat), only the display changes, and the selection is saved later (lazy in select
  // of core.js). syncSelection updates the color and border in both cases.
  if (rowChanged) select([id], { lazy: repeat });
  setActive(next);
}
/** Keys of the table, only with a cell selected. Returns false to leave the key to the usual handling. */
function onKey(e) {
  if (!active || !S.index.has(active.id) || host.querySelector('td input, td select')) return false;
  const k = e.key, c = cols[active.col], td = cellOf(active);
  if (!c || !td) return false;
  if (k.startsWith('Arrow') && !e.shiftKey) { const d = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }[k]; move(...d, e.repeat); return true; }
  if (k === 'Tab') { move(0, e.shiftKey ? -1 : 1, e.repeat); return true; }
  if (k === 'Enter' || k === 'F2') { startEdit(td); return true; }
  if (k === ' ' && c.kind === 'flag') { toggleFlag(active.id, c.key); return true; }
  if ((k === 'Delete' || k === 'Backspace') && (c.kind === 'attr' || c.kind === 'flag')) { // Clear the value. Ctrl+Z restores it.
    if (S.index.get(active.id)?.node.meta.attrs[c.key] !== undefined) attrSave(active.id, c.key, null);
    return true;
  }
  if (k === 'Escape') { setActive(null); return false; } // Clearing the selection works like the usual Esc
  // Typing starts editing with that character. In the node column, the usual typing handles it.
  if (k.length === 1 && (c.kind === 'attr' || c.kind === 'note')) { startEdit(td, k); return true; }
  return false;
}

// ---------- Columns: visibility, and width of the node column ----------
/** All columns, including hidden ones. id is used in the setting for hidden columns (ui.display.tableHidden). */
function allColumns(keys) {
  return [
    { id: 'text', kind: 'text', label: localized('Node'), by: 'text' },
    { id: 'note', kind: 'note', label: localized('Note'), by: 'note' },
    { id: 'parent', kind: 'ro', label: localized('Parent') },
    ...keys.map((k) => ({ id: 'attr:' + k, kind: isFlagCol(k) ? 'flag' : 'attr', key: k, label: S.doc.schema.attrs[k]?.label || systemLabel(k), by: 'attr:' + k, title: tagPath(k) })),
    ...SYSTEM_TAGS.map((k) => ({ id: 'attr:' + k, kind: 'ro', sys: true, key: k, label: '⚙' + systemLabel(k), by: 'attr:' + k, title: localized('{name} (automatic, read-only)\n{description}', { name: systemLabel(k, { full: true }), description: systemDescription(k) }) })),
    { id: 'updatedAt', kind: 'ro', label: localized('Updated at'), by: 'updatedAt' }, { id: 'updatedBy', kind: 'ro', label: localized('Updated by') }, { id: 'createdAt', kind: 'ro', label: localized('Created at'), by: 'createdAt' }, { id: 'children', kind: 'ro', label: localized('Children'), by: 'children', num: true },
  ];
}
const setDisplay = (patch) => setUI({ display: { ...displaySettings(), ...patch } });
const hiddenSet = () => new Set(displaySettings().tableHidden || []);
function setHidden(ids) { active = null; setDisplay({ tableHidden: [...ids] }); }
/** Right-click on a heading: hide the column or choose the columns. */
function headerMenu(e, c) {
  const hid = hiddenSet();
  showMenu(e.clientX, e.clientY, [
    { label: localized('Hide {name} column', { name: c.label }), run: () => { hid.add(c.id); setHidden(hid); } },
    { label: localized('Choose columns…'), run: () => openColumnsPanel(host.querySelector('.tcols-btn')) },
    hid.size ? { label: localized('Show all hidden columns ({count})', { count: hid.size }), run: () => setHidden([]) } : null,
    c.kind === 'text' && displaySettings().tableNodeWidth > 0 ? { label: localized('Reset the node column to automatic width'), run: () => setDisplay({ tableNodeWidth: 0 }) } : null,
  ].filter(Boolean));
}
let colsPanel = null, colsWin = null; // app/window.js supplies the frame, heading, moving, Esc, and closing on an outside click
function closeColumnsPanel() { colsWin?.close(); }
/** Window with a check box for each column, applied at once. System tags can be switched together. */
function openColumnsPanel(anchor) {
  if (colsPanel) { closeColumnsPanel(); return; }
  const draw = () => {
    const hid = hiddenSet();
    const groups = [[localized('Basic'), allCols.filter((c) => !c.key)], [localized('Tags and attributes'), allCols.filter((c) => c.key && !c.sys)], [localized('System tags (automatic)'), allCols.filter((c) => c.sys)]];
    const toggle = (ids, show) => { const s2 = hiddenSet(); for (const id of ids) { if (show) s2.delete(id); else s2.add(id); } setHidden(s2); setTimeout(draw, 0); };
    body.replaceChildren(
      h('div', { class: 'pop-body tcols-body' },
        groups.filter(([, list]) => list.length).map(([name, list]) => [
          h('div', { class: 'pop-label' }, name,
            h('span', {}, h('button', { class: 'mini', onclick: () => toggle(list.map((c) => c.id), true) }, localized('Show all')), ' ', h('button', { class: 'mini', onclick: () => toggle(list.map((c) => c.id), false) }, localized('Hide all')))),
          h('div', { class: 'tcols-list' }, list.map((c) => h('label', { class: 'ds-check' }, h('input', { type: 'checkbox', checked: !hid.has(c.id), onchange: (e) => toggle([c.id], e.target.checked) }), ' ' + c.label))),
        ]),
        h('div', { class: 'pop-foot muted' }, localized('Right-click a heading to hide its column. Drag the right edge of the node heading to resize it. Double-click the edge to reset it.'))));
  };
  const body = h('div', { class: 'tcols-wrap' });
  const me = openWindow({ kind: 'popover', cls: 'tcols-pop', title: localized('Table columns'), content: body, closeOnAway: true, awayIgnore: '.tcols-btn',
    onClose: () => { if (colsWin === me) { colsWin = null; colsPanel = null; } }, onReset: () => placeNear(me.w, anchor || host) });
  colsWin = me; colsPanel = me.w;
  colsPanel.draw = draw; // Redraw when a column is hidden elsewhere, for example from a heading
  draw();
  placeNear(me.w, anchor || host);
}
/**
 * Handle at the right end of the heading for the width of the node column. It resizes while dragging and saves on
 * release. Double-click makes the width automatic.
 */
function resizeHandle() {
  return h('span', { class: 'col-resize', title: localized('Drag to resize the column. Double-click to reset it.'),
    onclick: (e) => e.stopPropagation(),
    ondblclick: (e) => { e.stopPropagation(); setDisplay({ tableNodeWidth: 0 }); },
    onpointerdown: (e) => {
      e.preventDefault(); e.stopPropagation();
      const z = clampCssZoom(S.ui.viewport?.zoom ?? 1);
      const th = e.currentTarget.closest('th'), x0 = e.clientX, w0 = th.getBoundingClientRect().width / z;
      const grip = e.currentTarget; try { grip.setPointerCapture(e.pointerId); } catch { /* Works even without pointer capture */ }
      let w = w0;
      const mv = (ev) => { w = Math.max(120, Math.min(1600, Math.round(w0 + (ev.clientX - x0) / z))); host.style.setProperty('--tcol-w', w + 'px'); host.classList.add('tcol-fixed'); };
      const up = () => { grip.removeEventListener('pointermove', mv); grip.removeEventListener('pointerup', up); grip.removeEventListener('pointercancel', up); if (w !== w0) setDisplay({ tableNodeWidth: w }); };
      grip.addEventListener('pointermove', mv); grip.addEventListener('pointerup', up); grip.addEventListener('pointercancel', up);
    } });
}

// ---------- Rendering ----------
function render() {
  if (!host || !S.doc || editing) return;
  const list = visibleList();
  order = list.map((x) => x.node.id);
  const keys = allAttrKeys().map(([k]) => k);
  const sel = new Set(S.ui.selection || []);
  const sort = S.ui.sort || {};
  // Columns: node text, parent, tags, system tags, dates, and others (kind: text = node text, attr = value, flag =
  // tag without a value, ro = automatic)
  const ds = displaySettings(), hidden = new Set(ds.tableHidden || []);
  allCols = allColumns(keys);
  cols = allCols.filter((c) => !hidden.has(c.id) && (c.id !== 'note' || ds.notes !== false));
  fixActive(sel);

  const head = h('tr', {}, cols.map((c) => h('th', {
    'data-colid': c.id,
    oncontextmenu: (e) => { e.preventDefault(); e.stopPropagation(); headerMenu(e, c); },
    class: [c.kind === 'ro' ? 'ro' : 'ed', c.sys ? 'sys-col' : '', c.kind === 'text' ? 'tcol' : '', sort.by && sort.by === c.by ? 'sorted' : ''].filter(Boolean).join(' '),
    title: (c.title ? c.title + '\n' : '') + (c.by ? localized('Click the heading to sort') : '') + (c.kind === 'ro' ? localized(' (automatic, read-only)') : c.kind === 'flag' ? localized(' (click ☐ to toggle)') : c.kind === 'attr' ? localized(' (select a cell and press Enter, double-click, or type to edit)') : ''),
    onclick: c.by ? () => (sort.by !== c.by ? setSort(c.by) : sort.dir === 'desc' ? setSort(null) : setSort(c.by, 'desc')) : null,
  }, c.label, sort.by && sort.by === c.by ? (sort.dir === 'desc' ? ' ▼' : ' ▲') : '', c.kind === 'text' ? resizeHandle() : null)));

  const rows = list.map(({ node: n, parent, depth }) => {
    const m = n.meta, icons = iconsOf(n), calc = calcMap().get(n.id) || {};
    const td = (c, i) => {
      const base = { 'data-col': i };
      if (c.kind === 'text') {
        return h('td', { ...base, class: 'tcell-text', style: { '--bc': branchColor(n), '--indent': depth * 14 + 'px' }, title: localized('Double-click or press Enter or F2 to edit the node text') },
          h('div', { class: 'tc-wrap' }, icons ? h('span', { class: 'ticons' }, icons) : null, h('span', { class: 'text' + (n.textPinned ? '' : clampClass()) }, n.text)));
      }
      if (c.kind === 'note') {
        const hasNote = !!(n.note || '').trim();
        const expanded = hasNote && (!!n.notePinned || !!ds.notesAll);
        let body = '';
        if (expanded) {
          body = h('div', { class: 'tnote npin' + (n.notePinned ? '' : ' npin-all') }, n.note);
        } else if (hasNote) {
          const p = longTextPreview(n.note);
          body = h('div', { class: 'tnote-preview' }, '📝 ', p.first, p.lines > 1 ? h('span', { class: 'muted' }, localized(' … ({count} lines)', { count: p.lines })) : null);
        }
        return h('td', { ...base, class: 'editable tcell-note', title: hasNote ? n.note + '\n\n' + localized('Click, double-click, or press Enter to edit the note') : localized('Double-click, press Enter, or type to add a note') }, body);
      }
      if (c.kind === 'flag') {
        const on = m.attrs[c.key] !== undefined;
        return h('td', { ...base, class: 'flag' + (on ? ' on' : ''), title: (on ? localized('Click to remove {tag}') : localized('Click to add {tag}')).with({ tag: tagPath(c.key) }) },
          h('button', { class: 'tflag', tabindex: '-1', onclick: (e) => { e.stopPropagation(); setActive({ id: n.id, col: i }, { scroll: false }); toggleFlag(n.id, c.key); } }, on ? '☑' : '☐'));
      }
      if (c.kind === 'attr') {
        const k = c.key, raw = m.attrs[k], def = S.doc.schema.attrs[k] || {};
        let body = null, title = localized('Double-click, press Enter, or type to edit. Clear the value to remove it.');
        if (isLiveFormula(raw)) { // Formula of the node: show the result, and the formula while editing
          body = calc[k] !== undefined ? [h('i', { class: 'calc-mark' }, 'Σ'), attrValueText(calc[k])] : h('span', { class: 'terr' }, localized('⚠ Formula'));
          title = localized('Formula: {formula}{error}\nDouble-click or press Enter to edit the formula.', { formula: raw, error: calc[k] === undefined ? '\n' + (calcMap().errors?.get(n.id)?.[k] || localized('Could not calculate')) : '' });
        } else if (raw === true) body = h('span', { class: 'tcheck', title: localized('Tag without a value') }, '✓');
        else if (raw !== undefined && def.type === 'select') { // Select values use chips in the same colors as on the map and in the charts
          const opts = choicesOf(k, def), color = valueColor(k, String(raw), Math.max(0, opts.indexOf(String(raw))));
          body = h('span', { class: 'tag tval-chip', style: { '--tc': color } }, tagValueText(k, raw));
        } else if (typeof raw === 'string' && raw.includes('\n')) { const p = longTextPreview(raw); body = [p.first, h('span', { class: 'muted' }, localized(' … ({count} lines)', { count: p.lines }))]; title = raw + '\n\n' + localized('Double-click or press Enter to edit the full text'); }
        else if (raw !== undefined) body = tagValueText(k, raw);
        return h('td', { ...base, class: 'editable' + (typeof raw === 'number' || (isLiveFormula(raw) && typeof calc[k] === 'number') ? ' num' : ''), title }, body ?? '');
      }
      // Automatic column (read-only)
      const v = c.sys ? S.sys?.get(n.id)?.[c.key] : undefined;
      const text = c.sys ? (v === undefined ? '' : tagValueText(c.key, v))
        : c.id === 'parent' ? (parent ? oneLine(parent.text, 18) : '—')
        : c.id === 'updatedAt' ? fmtDate(m.system.updatedAt) : c.id === 'updatedBy' ? actorLabel(m.system.updatedBy)
        : c.id === 'createdAt' ? fmtDate(m.system.createdAt) : c.id === 'children' ? (n.children.length || '') : '';
      return h('td', { ...base, class: 'ro' + (c.sys ? ' sys-col' : '') + (c.num ? ' num' : ''), title: localized('Automatic value (read-only)') }, text);
    };
    const tr = h('tr', { 'data-id': n.id, class: sel.has(n.id) ? 'selected' : '' }, cols.map(td));
    tr.addEventListener('click', (e) => {
      if (e.target.closest('input, select, .nexp')) return;
      const cell = e.target.closest('td[data-col]');
      const cur = S.ui.selection || [];
      if (e.ctrlKey || e.metaKey || e.shiftKey) { select(cur.includes(n.id) ? cur.filter((x) => x !== n.id) : [...cur, n.id]); return; }
      if (cell) active = { id: n.id, col: Number(cell.dataset.col) };
      if (editing?.el.contains(e.target)) return; // Inside the text being edited, leave the mouse to the browser
      // A click on text in the node column edits it with the cursor there. Other columns, and the space outside the
      // text, only select.
      const textEl = cell && cols[Number(cell.dataset.col)]?.kind === 'text' ? e.target.closest('.text') : null;
      const noteEl = cell && cols[Number(cell.dataset.col)]?.kind === 'note' ? e.target.closest('.tnote, .tnote-preview') : null;
      const caret = textEl ? caretOffsetAt(textEl, e.clientX, e.clientY) : noteEl && noteEl.matches('.tnote') ? caretOffsetAt(noteEl, e.clientX, e.clientY) : null;
      if (cur.length !== 1 || cur[0] !== n.id) select([n.id]); else setActive(active, { scroll: false });
      if (textEl) requestAnimationFrame(() => beginEdit(n.id, { caret }));
      else if (noteEl) requestAnimationFrame(() => beginEditNote(n.id, { caret }));
    });
    tr.addEventListener('dblclick', (e) => {
      const cell = e.target.closest('td[data-col]');
      if (!cell || e.target.closest('input, select, .tflag, .nexp')) return;
      active = { id: n.id, col: Number(cell.dataset.col) };
      startEdit(cell);
    });
    return tr;
  });

  const table = h('table', { class: 'grid' }, h('thead', {}, head), h('tbody', {}, rows));
  const top = host.scrollTop, left = host.scrollLeft;
  setClampVars(host);
  if (ds.tableNodeWidth > 0) host.style.setProperty('--tcol-w', ds.tableNodeWidth + 'px'); else host.style.removeProperty('--tcol-w');
  host.classList.toggle('tcol-fixed', ds.tableNodeWidth > 0);
  const info = h('div', { class: 'table-info' },
    h('button', { class: 'mini tcols-btn', title: localized('Choose which columns to show. You can also hide columns by right-clicking a heading.'), onclick: (e) => openColumnsPanel(e.currentTarget) }, localized('Columns…') + (hidden.size ? localized(' ({count} hidden)', { count: hidden.size }) : '')), ' ',
    h('b', {}, tn('{count} items', list.length)), localized(' / {count} total ', { count: S.index.size }),
    h('span', { class: 'muted' }, localized('Click a cell to select it. Press Enter or F2, double-click, or type to edit. For Japanese input, press Enter first. Use the arrow keys or Tab to move, and Delete to clear the value. Click ☐ to toggle a tag. Click a heading to sort. Gray columns contain automatic values.')));
  viewZoom.syncRender(info, table);
  host.replaceChildren(info, table);
  markClamped(table, (t) => t.closest('tr').dataset.id, (id) => { if (!(S.ui.selection || []).includes(id)) select([id]); });
  host.scrollTop = top; host.scrollLeft = left;
  if (active) setActive(active, { scroll: false });
}

function navigate(dir, extend, repeat = false) { // repeat: the key is held down, so saving the selection waits
  // Without a selected cell, or when extending the selection with Shift, move up and down by rows
  let i = order.indexOf((S.ui.selection || []).slice(-1)[0]);
  if (dir === 'up') i = Math.max(0, i - 1); else if (dir === 'down') i = Math.min(order.length - 1, i + 1); else return;
  if (i < 0) i = 0;
  select(extend ? [...S.ui.selection, order[i]] : [order[i]], { lazy: repeat });
  reveal(order[i]);
}
function reveal(id) {
  const td = host.querySelector(`tr[data-id="${CSS.escape(id)}"] td`);
  if (td) revealCell(td); // Keep it clear of the heading
}

// Screen state that affects the rows, columns, or look of the table. Rebuild the table only when one of these
// changes.
const REBUILD = ['view', 'map', 'filter', 'sort', 'selFilter', 'branchFilters', 'branchFocus', 'display', 'layout'];
on('ui', (patch) => {
  if (!host || S.ui.view !== 'table') return;
  if (patch && 'viewport' in patch) viewZoom.apply();
  if (host.querySelector('td input, td select, td .tnote-edit')) return; // Do not redraw while a cell is being edited or viewed
  if (patch && 'view' in patch) active = null;
  if (!patch || REBUILD.some((k) => k in patch)) { render(); if (colsPanel && (!patch || 'display' in patch)) colsPanel.draw(); return; }
  if ('selection' in patch) syncSelection(); // Selection only: update the color and border
});
on('map-zoom', (z) => viewZoom.apply(z));
on('sel-preview', () => { if (host && S.ui.view === 'table' && !host.querySelector('td input, td select, td .tnote-edit')) syncSelection(); }); // Unsaved selection while a key is held down

function tableNoteElement(id, { readOnly = false, onPinToggle, onCopy } = {}) {
  const td = host.querySelector(`tr[data-id="${CSS.escape(id)}"] td.tcell-note`);
  const n = S.index.get(id)?.node;
  if (!td || !n) return null;
  td.classList.add('editing');
  const box = h('div', { class: 'tnote-edit', tabindex: readOnly ? '-1' : null }, n.note || '');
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
  td.replaceChildren(box, bar);
  box._setPinUI = (pinned, hasText) => {
    copyBtn.disabled = !hasText;
    if (pinBtn) {
      pinBtn.textContent = pinned ? localized('📌 Pinned (unpin)') : localized('📌 Pin');
      pinBtn.classList.toggle('on', !!pinned);
    }
  };
  const cleanup = () => {
    if (readOnly) {
      document.removeEventListener('pointerdown', onAway, true);
      box.removeEventListener('keydown', onEsc);
    }
    td.classList.remove('editing');
    box._onEditEnd = null;
    if (readOnly) render();
  };
  const onAway = (e) => { if (!td.contains(e.target)) cleanup(); };
  const onEsc = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cleanup(); } };
  box._onEditEnd = cleanup;
  if (readOnly) {
    keysBox.replaceChildren(keyHints([[localized('Esc / click outside'), localized('Close')]]));
    box._setPinUI(!!n.notePinned, !!(n.note || '').trim());
    document.addEventListener('pointerdown', onAway, true);
    box.addEventListener('keydown', onEsc);
    box.focus({ preventScroll: true });
  } else {
    box._onLongMode = (long, switched) => {
      const keys = keyHints(noteEditKeyHints(long));
      keysBox.replaceChildren(...(long && switched ? [h('div', { class: 'mh-switched', role: 'status' }, localized('The note now has a line break. Save with '), h('kbd', {}, 'Ctrl+Enter'))] : []), keys);
    };
  }
  revealCell(td);
  return box;
}

registerView({ id: 'table', get name() { return localized('Table'); }, mount, render, navigate, reveal, onKey, textElement: (id) => host.querySelector(`tr[data-id="${id}"] .text`), noteElement: tableNoteElement });

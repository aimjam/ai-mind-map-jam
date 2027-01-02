// Map management: list (title, number of nodes, modification date, and so on), opening, renaming, duplicating,
// deleting, restoring deleted maps, and importing files.
// The title of a map is the text of its root node. The file name is secondary and mostly used internally.
// Maps with a note on the root node have 📝, which opens the note.
// Deleted maps stay in backups/ and can be restored from the list of deleted maps here, or by an AI with
// list_deleted_maps and restore_map.
import { S, on, act, call, h, notify, copyText, fmtDate, actorLabel } from '/app/core.js';
import { icon } from '/app/icons.js';
import { sizeText as size } from '/app/filelist.js';
import { inlineInput } from '/app/inline.js';
import { openNewMap } from '/app/newmap.js';
import { openViewWindow } from '/app/windows.js';
import { mapExtensions } from '/app/mapextensions.js';
import { askConfirm, askYesNo, openDialog } from '/app/dialog.js';
import { textFor } from '/shared/t.js';

const { t: localized } = textFor(import.meta.url);

const preview = (t, max = 160) => (t.length > max ? t.slice(0, max) + '…' : t);

export function openMapManager() {
  if (document.getElementById('map-manager')) return;
  let maps = null, deleted = null, showDeleted = false, busy = false;
  const openNotes = new Set(); // Maps whose note is open (by file name)
  const list = h('div', { class: 'mm-list' });
  const trash = h('div', { class: 'mm-trash' });
  const extensionBar = h('div');

  async function load() {
    try {
      await extensions.load();
      [maps, deleted] = await Promise.all([call('list_maps', { detail: true, ...extensions.args() }), call('list_deleted_maps', { limit: 50 })]);
    } catch (err) { notify(err.message, 'error'); maps = maps || []; deleted = deleted || []; }
    draw();
  }
  const run = async (fn) => { if (busy) return; busy = true; try { await fn(); } finally { busy = false; load(); } };
  const extensions = mapExtensions({ run, redraw: load }); // Turning an extension on or off for each map

  // Item being edited. Its name part becomes an input, and the other columns of the row do not move
  let editing = null;   // { name: file name of the map, field: 'title' | 'file' }
  let pendingFocus = null;
  const startEdit = (m, field) => { editing = { name: m.name, field }; draw(); };
  // Show a title with line breaks (a root node with several lines) as one line in the input
  const oneLine = (t) => String(t || '').replace(/\s*\n\s*/g, ' ');

  // Sorting by name, contents, or update. Remembered in this browser, so that it is the same next time (it works even
  // if that fails)
  const SORT_KEY = 'mindmap.mapManager.sort';
  const SORT_KEYS = ['title', 'nodes', 'updated'];
  let sort = { key: 'updated', dir: 'desc' };
  try { const s = JSON.parse(localStorage.getItem(SORT_KEY)); if (s && SORT_KEYS.includes(s.key) && ['asc', 'desc'].includes(s.dir)) sort = s; } catch { /* Sorting works even if it cannot be remembered */ }
  const sortValue = (m, key) => (key === 'title' ? oneLine(m.title) || m.name : key === 'nodes' ? (m.nodes ?? -1) : (Date.parse(m.updatedAt) || 0));
  const sortedMaps = (list) => {
    const collator = new Intl.Collator(S.locale, { numeric: true });
    const dir = sort.dir === 'asc' ? 1 : -1;
    return [...list].sort((a, b) => {
      const x = sortValue(a, sort.key), y = sortValue(b, sort.key);
      const c = typeof x === 'string' ? collator.compare(x, y) : x - y;
      return c * dir || collator.compare(a.name, b.name);
    });
  };
  // Clicking the same column switches the direction. A new column starts ascending for titles, and descending for
  // numbers and dates
  const setSort = (key) => {
    sort = sort.key === key ? { key, dir: sort.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: key === 'title' ? 'asc' : 'desc' };
    try { localStorage.setItem(SORT_KEY, JSON.stringify(sort)); } catch { /* Fine if it cannot be remembered */ }
    draw();
  };
  const sortHead = (key, label) => {
    const on = sort.key === key;
    return h('button', { class: 'mm-sort' + (on ? ' on' : ''), title: localized('Sort by {label}. Click again to reverse the order.', { label }), onclick: () => setSort(key) },
      label, h('span', { class: 'mm-sort-mark' }, on ? (sort.dir === 'asc' ? '▲' : '▼') : '↕'));
  };

  // Rename the title. It is the text of the root node, so that text changes too
  // Note: confirming a title that had several lines turns it into one line
  function editCell(m, field) {
    const isTitle = field === 'title';
    const input = inlineInput({
      value: isTitle ? oneLine(m.title) : m.name,
      placeholder: isTitle ? localized('Map title (root node text)') : localized('New filename (without extension)'),
      className: 'mm-input ' + (isTitle ? 'is-title' : 'is-file'),
      allowEmpty: false,
      onSave: (v) => {
        if (isTitle) { run(async () => { if (v !== oneLine(m.title)) await act('rename_map', { name: m.name, to: m.name, title: v }); }); return; }
        run(async () => {
          if (v === m.name) return;
          // If there is a data folder (maps/<name>.data/), always ask whether to rename it too
          let moveData;
          if (m.dataFiles) {
            moveData = await askYesNo(localized('Map files folder'), localized('This map has {count} internal files in maps/{name}.data/.\n\nRename the folder to {target}.data too? Keeping the existing folder name detaches its files from this map.', { name: m.name, count: m.dataFiles, target: v }), { yes: localized('Rename folder'), no: localized('Keep folder name') });
            if (moveData === null) return;
          }
          const r = await act('rename_map', { name: m.name, to: v, ...(moveData !== undefined ? { moveData } : {}) });
          if (r) {
            notify(localized('Renamed file to {name}', { name: r.to }) + (r.to !== v ? localized(' (used an available filename)') : '') + (r.movedData ? localized(' (renamed its folder too)') : ''), 'success');
            if (S.ui.map === r.from) await act('open_map', { name: r.to });
          }
        });
      },
      onDone: () => { editing = null; draw(); },
    });
    pendingFocus = input;
    return h('div', { class: 'mm-name mm-editing' },
      h('div', { class: 'mm-edit-head' }, h('span', { class: 'mm-label' }, isTitle ? localized('Title') : localized('Filename')), h('span', {}, localized('Enter to save, Esc to cancel'))),
      input);
  }
  const duplicate = (m) => run(async () => {
    // If there is a data folder (maps/<name>.data/), always ask whether to copy its files too
    let copyData;
    if (m.dataFiles) {
      copyData = await askYesNo(localized('Map files folder'), localized('This map has {count} internal files in maps/{name}.data/.\n\nCopy the files to the duplicate map\'s folder?', { name: m.name, count: m.dataFiles }), { yes: localized('Copy files'), no: localized('Leave files in original map') });
      if (copyData === null) return;
    }
    const r = await act('duplicate_map', { name: m.name, ...(copyData !== undefined ? { copyData } : {}) });
    if (r) notify(localized('Duplicated {name}', { name: r.from }) + (r.copiedData ? localized(' (copied internal files too)') : ''), 'success');
  });
  const remove = async (m) => {
    if (maps.length <= 1) { notify(localized('Create another map before deleting the last map'), 'warn'); return; }
    const extra = [m.comments ? localized('This also deletes {count} unsent comments. ', { count: m.comments }) : '', m.refs ? localized('This removes links to {count} reference files. The files remain. ', { count: m.refs }) : '', m.dataFiles ? localized('The {count} internal files in maps/{name}.data/ remain.', { name: m.name, count: m.dataFiles }) : '', (m.rootNote || '').trim() ? '\n📝 ' + localized('Root note') + '\n' + preview(m.rootNote.trim(), 800) + '\n' : ''].join('');
    if (!(await askConfirm(localized('Delete map'), localized('Delete {name} ({count} nodes)?\n{details}\nRestore it from Deleted maps in this window.', { name: m.title || m.name, count: m.nodes ?? '?', details: extra }), localized('Delete')))) return;
    run(async () => {
      const wasOpen = S.ui.map === m.name;
      const r = await act('delete_map', { name: m.name });
      if (!r) return;
      notify(localized('Deleted {name}. You can restore it from Deleted maps.', { name: m.title || m.name }), 'success');
      if (wasOpen) { const next = maps.find((x) => x.name !== m.name); if (next) await act('open_map', { name: next.name }); }
    });
  };
  // If a map with the same file name exists, the server restores under a free name, such as "name-2"
  const restore = (d) => run(async () => {
    const r = await act('restore_map', { id: d.id });
    if (r) notify(localized('Restored {title} (filename: {name})', { title: d.title || r.restored, name: r.restored }), 'success');
  });

  function draw() {
    if (!maps) { list.replaceChildren(h('p', { class: 'muted' }, localized('Loading…'))); return; }
    const rows = [h('div', { class: 'mm-row mm-head' }, sortHead('title', localized('Map name')), sortHead('nodes', localized('Contents')), sortHead('updated', localized('Updated')), h('span', {}, localized('Actions')))];
    for (const m of sortedMaps(maps)) {
      const open = m.name === S.ui.map;
      const noteOn = openNotes.has(m.name) && !!m.rootNote;
      const editField = editing && editing.name === m.name ? editing.field : null; // While editing, replace the name with an input
      // A click anywhere in the row opens the map, except on buttons, icons, and inputs
      const openRow = (e) => { if (!open && !e.target.closest('button, input, label, .mm-btns, .mm-icons')) act('open_map', { name: m.name }); };
      rows.push(h('div', { class: 'mm-row' + (open ? ' open' : '') + (!open && !editField ? ' is-openable' : ''), title: open || editField ? undefined : localized('Click to open {name}', { name: m.title || m.name }), onclick: openRow },
        editField ? editCell(m, editField) : h('div', { class: 'mm-name' },
          // First line: title (most prominent), status, and icon buttons (📝 and ✏️ together)
          h('div', { class: 'mm-titleline' },
            h('button', { class: 'linklike mm-title', title: (open ? localized('This map is currently open') : localized('Click to open')) + (m.title ? '\n' + m.title : ''), onclick: () => { if (!open) act('open_map', { name: m.name }); } }, m.error ? m.name : ((m.title || localized('(Untitled)')).split('\n')[0])),
            h('span', { class: 'mm-icons' },
              m.rootNote ? h('button', { class: 'mm-ic' + (noteOn ? ' on' : ''), title: noteOn ? localized('Close note') : localized('View root note: {note}', { note: preview(m.rootNote) }), onclick: () => { if (noteOn) openNotes.delete(m.name); else openNotes.add(m.name); draw(); } }, '📝') : null)),
          // Second line: file name (secondary)
          h('div', { class: 'mm-fileline' },
            h('span', { class: 'mm-label' }, localized('File')),
            h('span', { class: 'mm-file' }, m.name + '.json')),
          extensions.check(m),
          m.error ? h('div', { class: 'ref-warn' }, '⚠ ' + localized('Could not load: {error}', { error: m.error })) : null),
        h('span', { class: 'muted mm-stat' }, m.error ? '' : [localized('Nodes {count}', { count: m.nodes }), m.groups ? localized('Groups {count}', { count: m.groups }) : '', m.refs ? localized('References {count}', { count: m.refs }) : '', ].filter(Boolean).join(' · '), !m.error && m.comments ? [' · ', icon('comment'), ' ' + m.comments] : null),
        h('span', { class: 'muted mm-stat', title: size(m.size) }, fmtDate(m.updatedAt)),
        h('div', { class: 'mm-btns' },
          // Upper row: renaming (text buttons)
          h('div', { class: 'mm-btns-row' },
            h('button', { class: 'mm-txt', title: localized('Rename the map and its root node'), onclick: () => startEdit(m, 'title') }, localized('Rename title')),
            h('button', { class: 'mm-txt', title: localized('Rename the file. If a filename is in use, an available name will be used.'), onclick: () => startEdit(m, 'file') }, localized('Rename file'))),
          // Lower row: open, duplicate, delete (the open map shows its status instead of "open")
          h('div', { class: 'mm-btns-row main' },
            open ? h('span', { class: 'badge data' }, localized('Open')) : h('button', { class: 'mini', onclick: () => act('open_map', { name: m.name }) }, localized('Open')),
            h('button', { class: 'mini', title: localized('Open this map in another window that is view-only. The current map stays open here.'), onclick: () => openViewWindow({ map: m.name }) }, localized('New window')),
            h('button', { class: 'mini', title: localized('Duplicate the map. Unsent comments stay in the original map.'), onclick: () => duplicate(m) }, localized('Duplicate')),
            h('button', { class: 'mini danger', title: localized('Delete the map. You can restore it from Deleted maps.'), disabled: maps.length <= 1, onclick: () => remove(m) }, localized('Delete'))))));
      // 📝 shows the note of the root node below the row
      if (noteOn) rows.push(h('div', { class: 'mm-note' },
        h('div', { class: 'list-row' }, h('b', { class: 'grow' }, localized('Root note')),
          h('button', { class: 'mini', 'aria-label': localized('Copy root note'), title: localized('Copy the root note to the clipboard'),
            disabled: !m.rootNote.trim(), onclick: () => copyText(m.rootNote, localized('Root note')) }, '⧉ ' + localized('Copy'))),
        h('div', {}, m.rootNote)));
    }
    extensionBar.replaceChildren(extensions.bar(maps));
    list.replaceChildren(...rows);
    if (pendingFocus) { const p = pendingFocus; pendingFocus = null; p.start(); }
    const n = (deleted || []).length;
    trash.replaceChildren(...[
      h('button', { class: 'linklike', onclick: () => { showDeleted = !showDeleted; draw(); } }, (showDeleted ? '▾ ' : '▸ ') + localized('Deleted maps ({count})', { count: n })),
      showDeleted ? (n ? h('div', { class: 'mm-list' }, deleted.map((d) => h('div', { class: 'mm-row deleted' },
        h('div', { class: 'mm-name' },
          h('div', { class: 'mm-titleline' }, h('span', { class: 'mm-title-text', title: d.title || d.name }, (d.title || d.name).split('\n')[0])),
          h('div', { class: 'mm-fileline' }, h('span', { class: 'mm-label' }, localized('File')), h('span', { class: 'mm-file' }, d.name + '.json'))),
        h('span', { class: 'muted mm-stat' }, size(d.size)),
        h('span', { class: 'muted mm-stat' }, localized('Deleted {date}{actor}', { date: fmtDate(d.deletedAt), actor: d.by ? ' (' + actorLabel(d.by) + ')' : '' })),
        h('div', { class: 'mm-btns' }, h('div', { class: 'mm-btns-row main' },
          d.exists ? h('span', { class: 'badge', title: localized('A map already uses this filename. A free filename will be used.') }, localized('Name in use')) : null,
          h('button', { class: 'mini add', title: localized('Restore this map using an available filename'), onclick: () => restore(d) }, localized('Restore'))))))) :h('p', { class: 'muted' }, localized('No deleted maps.'))) : null].filter(Boolean)); // Remove null, which replaceChildren would show as the text "null"
  }

  const off = on('maps', load);
  const offUi = on('ui', (p) => {
    if (p && ('map' in p || 'language' in p)) draw();
  });
  // Common dialog (app/dialog.js). Stop listening for list updates when it closes
  const d = openDialog({ id: 'map-manager', cls: 'mm-dialog', title: localized('Map manager'), awayTrigger: '.map-manager-trigger', isBusy: () => busy,
    head: [
      h('button', { class: 'add', title: localized('Create a map and choose its sources, setup, and comments'), onclick: () => { close(); openNewMap(); } }, '＋ ', localized('New map')),
      h('button', { title: localized('Import a Markdown, OPML, FreeMind, or JSON file as a new map'), onclick: () => { close(); openNewMap({ pickFirst: true }); } }, '⇪ ', localized('Import file'))],
    note: localized('Click a title to open the map. The title is also the root node text. Restore deleted maps from the list below.'),
    content: [extensionBar, list, trash],
    onClose: () => { off(); offUi(); } });
  const close = () => d.close();
  draw();
  load();
}

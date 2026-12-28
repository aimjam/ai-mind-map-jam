// Map files (screen part): manages the files in the data folder maps/<map name>.data/.
// - Internal files on the references tab (plugins/refs/): shown as cards like references. service('files') supplies
// creating, editing, renaming, deleting, and the nodes that use a file
// (list / edit / create / rename / remove / isText)
// - Files tab in the left panel: only in maps where the references plugin is off (list, create, edit, rename, delete,
// nodes that use a file)
// - Value field for tags of the file type (metadata panel, tag window): choose from the list, create, or edit
// (valuefield.js in the app uses service('files').field)
// - Editing uses the long text window and backs up the file before saving (write_file in the server part). Comments
// to AI are available when opened from a tag of a node
// - Renaming: if nodes use the file, first ask whether to update their tag values too
import { openLongTextEditor } from '/app/valuefield.js';
import { askConfirm, askYesNo, openDialog } from '/app/dialog.js';
import { confirmAction } from '/app/window.js';
import { editInPlace } from '/app/inline.js';
import { sizeText as size } from '/app/filelist.js';
import { service } from '/app/core.js';
import { textFor } from '/shared/t.js';

const { t } = textFor(import.meta.url);

// Text types that can be edited here, including scripts. The server refuses files that are not UTF-8 when opening
// them. Saving keeps the BOM and line breaks
const TEXT_EXT = /\.(html?|css|js|mjs|cjs|ts|json|md|txt|csv|tsv|svg|xml|mmd|yaml|yml|toml|ini|cfg|conf|log|sql|ps1|psm1|psd1|py|pyw|bat|cmd|sh|vbs)$/i;
const htmlTemplate = () => `<!-- ${t('HTML that displays this node and its descendants (window.mindmap.data). External files and network access are unavailable.')} -->
<style>
  li { margin: 2px 0; }
</style>
<ul id="list"></ul>
<script>
  function draw(data) {
    const list = document.getElementById('list');
    list.replaceChildren(...data.children.map((c) => {
      const li = document.createElement('li');
      li.textContent = c.text;
      li.onclick = () => mindmap.select(c.id); // ${t('Click to select the node on the map')}
      return li;
    }));
  }
  draw(mindmap.data);
  mindmap.onData(draw); // ${t('Redraw when the map changes')}
</script>
`;
const cleanRel = (s) => String(s || '').trim().replace(/\\/g, '/').replace(/^\/+/, '');

export default function (api) {
  const { S, h, notify, act, fmtDate } = api;
  const call = (tool, args = {}) => api.callTool(tool, args);

  // List, reused for a short time and read again after a change
  let cache = null, cacheMap = null, cacheAt = 0, loading = null;
  async function list(force = false) {
    if (!force && cache && cacheMap === S.ui.map && Date.now() - cacheAt < 3000) return cache;
    if (loading) return loading;
    loading = call('list_files').then((r) => { cache = r; cacheMap = S.ui.map; cacheAt = Date.now(); return r; }).finally(() => { loading = null; });
    return loading;
  }
  const refresh = async () => { await list(true); redrawTab(); };

  /**
   * Edit a file (text only). With nodeId and key, comments to AI about that tag value are possible. Calls onSaved()
   * after saving
   */
  async function edit(rel, { nodeId = null, key = null, onSaved = null } = {}) {
    if (!TEXT_EXT.test(rel)) { notify(t('This editor supports text files only'), 'warn'); return; }
    let r;
    try { r = await call('read_file', { path: rel }); } catch (err) { notify(err.message, 'error'); return; }
    openLongTextEditor({
      title: t('File “{value1}” (map data folder)', { value1: (rel) }), value: r.text,
      note: t('maps/{value1}.data/{value2}. Saving keeps a backup in the References tab.', { value1: (S.ui.map), value2: (rel) }),
      onSave: async (text) => { try { await call('write_file', { path: rel, text }); notify(t('Saved “{value1}”', { value1: (rel) }), 'success'); await refresh(); onSaved?.(); } catch (err) { notify(err.message, 'error'); } },
      // Target of comments to AI: the tag value of the node when opened from a tag field, or the file itself
      // (reference comment) when opened from the references or files tab
      ai: nodeId && key ? { nodeId, key } : { kind: 'ref', id: 'file:' + cleanRel(rel), label: `maps/${S.ui.map}.data/${cleanRel(rel)}` },
    });
  }
  /** Window for creating a file. Calls onMade(path) afterwards */
  function create(onMade, suggest = t('html/new-page.html')) {
    const input = h('input', { type: 'text', value: suggest, style: { width: '100%' } });
    const msg = h('div', { class: 'muted small' });
    const createBtn = h('button', { onclick: () => go() }, t('Create'));
    const go = async () => {
      const rel = input.value.trim();
      createBtn.disabled = true;
      try {
        await call('write_file', { path: rel, text: /\.html?$/i.test(rel) ? htmlTemplate() : '', create: true });
        dlg.close(); await refresh(); onMade?.(cleanRel(rel));
      } catch (err) { msg.textContent = err.message; }
      finally { createBtn.disabled = false; }
    };
    const dlg = openDialog({ title: t('New file in the map data folder'), note: t('Create a file under maps/{value1}.data/. Use folder/name to place it in a subfolder. An .html file starts with an HTML viewer example.', { value1: (S.ui.map) }),
      hasDraft: () => input.value !== suggest, isBusy: () => createBtn.disabled,
      content: h('div', {}, input, msg, h('div', { class: 'btns' }, h('button', { onclick: () => dlg.close() }, t('Cancel')), confirmAction(createBtn))) });
    setTimeout(() => { input.focus(); input.setSelectionRange(input.value.lastIndexOf('/') + 1, input.value.replace(/\.[^.]*$/, '').length); }, 0);
  }
  /**
   * Rename a file. f = { path, users }. If nodes use it, first ask whether to update their tag values too. Returns
   * true if renamed
   */
  async function rename(f, to) {
    to = cleanRel(to);
    if (!to || to === f.path) return false;
    let updateTags;
    if (f.users?.length) {
      const names = f.users.slice(0, 5).map((u) => t('• {value1} (tag “{value2}”)', { value1: (u.text || t('(no text)')), value2: (u.key) })).join('\n') + (f.users.length > 5 ? t('\n… and {value1} more', { value1: (f.users.length - 5) }) : '');
      updateTags = await askYesNo(t('Rename file'),
        t('Rename “{value1}” to “{value2}”.\n\nTags on {value3} nodes reference this file.\n{value4}\n\nUpdate the tag values too? Keeping the old values will leave those references pointing to a missing file.', { value1: (f.path), value2: (to), value3: (f.users.length), value4: (names) }),
        { yes: t('Yes, update tags'), no: t('No, keep tag values') });
      if (updateTags === null) return false;
    }
    const r = await act('plugin_call', { plugin: 'files', tool: 'rename_file', args: { from: f.path, to, ...(updateTags !== undefined ? { updateTags } : {}) } });
    if (!r) return false;
    notify(t('Renamed “{value1}” to “{value2}”', { value1: (r.from), value2: (r.to) }) + (r.updatedNodes ? t(' (updated tags on {value1} nodes)', { value1: (r.updatedNodes) }) : ''), 'success');
    await refresh();
    return true;
  }
  /** Delete a file after confirmation, with a backup. Returns true if deleted */
  async function remove(f, { extra = '' } = {}) {
    const used = f.users?.length ? t('\n\nThis file is used by {value1} nodes. Their tag values will stay unchanged.', { value1: (f.users.length) }) : '';
    const map = S.ui.map;
    if (!(await askConfirm(t('Delete internal file'), t('Delete “{value1}” from disk?\nA backup is created first so you can restore the file from Backups.{value2}{value3}', { value1: (f.path), value2: (used), value3: (extra) }), t('Delete')))) return false;
    if (!await act('plugin_call', { map, plugin: 'files', tool: 'delete_file', args: { path: f.path, force: true } })) return false;
    await refresh();
    return true;
  }

  // ---------- Functions supplied to the value field of the file type and to internal files on the references tab
  // ----------
  api.service('files', {
    list, edit, create, rename, remove, isText: (rel) => TEXT_EXT.test(rel),
    field: ({ key, value, onSave, dataKey, className = '', nodeId }) => {
      const cur = typeof value === 'string' ? value : '';
      const sel = h('select', { 'data-key': dataKey, class: 'file-sel ' + className, title: t('Choose a file from the map data folder (maps/<map-name>.data/)'), onchange: (e) => { const v = e.target.value; if (v === '\u0001') { e.target.value = cur; create((rel) => onSave(rel)); return; } onSave(v || true); } },
        h('option', { value: '' }, t('— (none)')), cur ? h('option', { value: cur, selected: true }, cur) : null, h('option', { value: '\u0001' }, t('+ New file…')));
      list().then((r) => {
        const opts = r.files.map((f) => f.path);
        sel.replaceChildren(h('option', { value: '' }, t('— (none)')),
          ...opts.map((p) => h('option', { value: p, selected: p === cur }, p)),
          cur && !opts.includes(cur) ? h('option', { value: cur, selected: true }, t('{value1} (missing)', { value1: (cur) })) : null,
          h('option', { value: '\u0001' }, t('+ New file…')));
      }).catch(() => {});
      return h('span', { class: 'file-field' }, sel,
        h('button', { class: 'mini', disabled: !cur, title: cur ? t('Edit “{value1}”', { value1: (cur) }) : t('Choose a file to edit it'), onclick: (e) => { e.preventDefault(); if (cur) edit(cur, { nodeId, key }); } }, t('Edit…')));
    },
  });

  // ---------- Files tab in the left panel, only in maps without the references plugin (otherwise internal files on
  // the references tab) ----------
  let redrawTab = () => {};
  const tabDef = {
    id: 'files', label: t('Files'), after: 'refs', title: t('Files in the map data folder (maps/<map-name>.data/) used by File tags, including HTML'),
    render: (redraw) => {
      redrawTab = () => { if (S.ui.leftTab === 'files') redraw(); };
      const box = h('div', {}, h('p', { class: 'muted' }, t('Loading…')));
      list(true).then((r) => {
        const rows = r.files.map((f) => h('div', { class: 'ref-card' },
          h('div', { class: 'list-row' },
            h('span', { class: 'ref-icon' }, /\.html?$/i.test(f.path) ? '🌐' : '📄'),
            h('button', { class: 'linklike grow ref-title', title: t('Click to rename. For files used by nodes, you can also update their tag values.'), onclick: (e) => editInPlace(e.currentTarget, { value: f.path, placeholder: t('folder/name'), allowEmpty: false, onSave: (to) => rename(f, to) }) }, f.path),
            h('button', { class: 'mini', title: t('Delete after saving a backup'), onclick: () => remove(f) }, '×')),
          h('div', { class: 'list-row ref-btns' },
            h('span', { class: 'muted grow' }, t('{value1} · Modified {value2}', { value1: (size(f.size)), value2: (fmtDate(f.mtime)) })),
            TEXT_EXT.test(f.path) ? h('button', { class: 'mini', onclick: () => edit(f.path, f.users[0] ? { nodeId: f.users[0].id, key: f.users[0].key } : {}) }, t('Edit…')) : null),
          f.users.length ? h('div', { class: 'muted small' }, t('Used by: '), f.users.map((u) => h('button', { class: 'linklike', title: t('Tag “{value1}”', { value1: (u.key) }), onclick: () => { api.select([u.id]); api.emit('cmd', { name: 'focus', id: u.id }); } }, u.text || t('(no text)')))) : h('div', { class: 'muted small' }, t('Unused by nodes'))));
        box.replaceChildren(
          h('p', { class: 'muted' }, t('Store HTML and other files under maps/{value1}.data/ and select them from File tags, such as Diagram/HTML. Git tracks these files with the map. With References enabled, manage them under References → Internal files.', { value1: (S.ui.map) })),
          h('div', { class: 'btns' }, h('button', { onclick: () => create() }, t('+ New file')), h('button', { title: t('Refresh files changed elsewhere'), onclick: () => refresh() }, t('Refresh'))),
          rows.length ? rows : h('p', { class: 'muted' }, t('No files yet.')));
      }).catch((err) => box.replaceChildren(h('p', { class: 'muted' }, t('Could not list files: ') + err.message)));
      return [box];
    },
  };
  let offTab = null;
  const syncTab = () => {
    const want = !service('refs');
    if (want && !offTab) offTab = api.leftTab(tabDef);
    else if (!want && offTab) { const off = offTab; offTab = null; off(); }
  };
  syncTab();
  api.on('registry', syncTab);
  api.onDispose(() => { if (offTab) offTab(); });
  api.on('ui', (p) => { if (p && 'map' in p) cache = null; });
}

// One screen for creating a map and importing files.
// - New map: opens the screen at once. References are added with the button for choosing files and folders.
// - Import: first opens the dialog for choosing files, then this screen with the chosen files.
// The map is either created empty or imported mechanically. Requests to AI are added as 💬 comments instead of a
// separate method.
// Comments are written in their own window, for the whole map (root node) or for one file.
// After creation, the send dialog sends them together to the AI.
// Files are linked as references with the source role and stay where they are.
import { S, act, call, h, notify, on, service } from '/app/core.js';
import { icon } from '/app/icons.js';
import { commentBox } from '/app/commentbox.js';
import { parseIntent, withIntent } from '/shared/model.js';
// plugins/comments/ supplies the send dialog and preset editor. In maps where it is off, they are missing, so hide
// them or wait.
const editPresets = (kind) => service('comments')?.editPresets(kind);
async function openSendDialog(opts) {
  for (let i = 0; i < 40 && !service('comments'); i++) await new Promise((r) => setTimeout(r, 50)); // Right after opening the new map, wait briefly for the plugins to start
  const cm = service('comments');
  if (cm) cm.openSend(opts); else notify(localized('Enable AI comments in the Display panel to review and send comments.'), 'warn');
}
import { openFileDialog } from '/app/filedialog.js';
import { openDialog } from '/app/dialog.js';
import { confirmAction } from '/app/window.js';
import { setText } from '/app/textplace.js';
import { textFor } from '/shared/t.js';

const { t: localized, tn } = textFor(import.meta.url);

const IMPORT_EXT = ['md', 'markdown', 'txt', 'opml', 'mm', 'json'];
const FORMAT = { md: 'markdown', markdown: 'markdown', txt: 'markdown', opml: 'opml', mm: 'freemind', json: 'json' };
const extOf = (p) => String(p).split('.').pop().toLowerCase();
const importable = (f) => f.kind === 'file' && IMPORT_EXT.includes(extOf(f.path));
const basename = (p) => String(p).split(/[\\/]/).pop() || String(p);
const stemOf = (p) => basename(p).replace(/\.[^.]+$/, '');
const keyOf = (p) => String(p).toLowerCase();

/** Instruction filled in when sending. It can be changed first. */


const METHODS = [
  { id: 'empty', label: localized('Create a new map'), help: localized('Create a map with a title. AI can fill it from your sources and comments.') },
  { id: 'import', label: localized('Import as nodes'), help: localized('Convert the file\'s headings and lists directly into nodes.'), needsFile: true },
];

// ---------- Choosing files and folders (app/filedialog.js) ----------
/** Open the dialog. Returns the chosen items ({path, name, kind}), or an empty list if canceled. */
async function askItems(start, title, mode = 'both', opts = {}) {
  return (await openFileDialog({ title, mode, start, ok: localized('Add'), ...opts })) || [];
}

// ---------- Comment window, separate from the creation screen ----------
/**
 * Window for writing comments. Changes list (an array of comments) directly.
 * Click a preset to add or remove it, or type and press Enter. Closing also adds unfinished text.
 */
function openCommentDialog({ title, kind, list, label, onChange }) {
  // The same comment field as elsewhere (app/commentbox.js). The map does not exist yet, so comments are kept in
  // list.
  const changed = () => { box.refresh(); onChange?.(); };
  // Keep the request type in the list as a mark at the start of the text. comment_node reads the mark when the map is
  // created.
  const textOf = (x) => parseIntent(x).text, find = (t) => list.findIndex((x) => textOf(x) === t);
  const store = {
    items: () => list.map((x, i) => ({ ...parseIntent(x), remove: () => { list.splice(i, 1); changed(); } })),
    add: (t, intent) => { list.push(withIntent(t, intent, S.locale)); changed(); },
    toggle: (t, intent) => { const i = find(t); if (i >= 0) list.splice(i, 1); else list.push(withIntent(t, intent, S.locale)); changed(); },
    has: (t) => find(t) >= 0,
  };
  const box = commentBox(store, { presetsKind: kind, editPresets, placeholder: localized('Write a request about {label}', { label }), listLabel: () => localized('Comments on {label}', { label }) });
  // Redraw the buttons after the presets were edited, which changes the settings of the map
  const off = on('doc', () => { if (box.el.isConnected) box.refresh(); });
  // Common dialog (app/dialog.js; Esc closes only the front window). Closing also adds unfinished text.
  const d = openDialog({ cls: 'cm-dialog', title,
    note: localized('Closing this window adds your draft to the comments. The map setup shows the total.'),
    content: [box.el, h('div', { class: 'list-row' }, confirmAction(h('button', { onclick: () => d.close() }, localized('Done'))))],
    onClose: (reason) => { off?.(); const t = box.input.value.trim(); if (t && reason !== 'discard') list.push(t); onChange?.(); } });
  box.focus();
}

// ---------- Creation screen ----------
/** Creation screen. initialFiles are the files chosen first when importing. */
function wizard(initialFiles, initialName = '') {
  let files = initialFiles.map((f) => ({ ...f, comments: [] }));
  const mapComments = []; // Comments on the whole map (root node)
  let method = 'empty';
  let fav = { pinned: [], auto: [], last: null };
  let busy = false;
  let close = () => {};
  const hasImportable = () => files.some(importable);
  const meta = () => METHODS.find((m) => m.id === method);
  const commentCount = () => mapComments.length + files.reduce((s, f) => s + f.comments.length, 0);
  method = hasImportable() ? 'import' : 'empty';

  const name = h('input', { class: 'nm-name', value: initialName || (files[0] ? stemOf(files[0].path) : ''), placeholder: localized('Map title (also names the map)') });
  const fileBox = h('div', { class: 'nm-sec' });
  const methodBox = h('div', { class: 'nm-sec' });
  const status = h('span', { class: 'muted grow' });
  const goBtn = h('button', { onclick: () => run() });

  // Adding and removing files, and frequent folders
  const addFiles = (items) => {
    for (const f of items) if (!files.some((x) => keyOf(x.path) === keyOf(f.path))) files.push({ ...f, comments: [] });
    if (!name.value.trim() && files[0]) name.value = stemOf(files[0].path);
    draw();
  };
  async function loadFav() { try { fav = await call('list_folders'); } catch (err) { notify(err.message, 'error'); } draw(); }
  async function pickHere(dir) { addFiles(await askItems(dir, localized('Choose files and folders to link'))); await loadFav(); }
  async function registerFolder() {
    const f = (await askItems(fav.last?.path, localized('Choose a folder to pin'), 'folder', { ok: localized('Pin'), register: false }))[0];
    if (!f) return;
    try { await call('pin_folder', { path: f.path, on: true }); } catch (err) { notify(err.message, 'error'); }
    await loadFav();
  }
  async function unpin(p) { try { await call('pin_folder', { path: p, on: false }); } catch (err) { notify(err.message, 'error'); } await loadFav(); }
  async function hideAuto(p) { try { await call('hide_folder', { path: p }); } catch (err) { notify(err.message, 'error'); } await loadFav(); }

  function commentButton(list, label, kind, caption, title) {
    const button = h('button', { class: 'mini', title, onclick: () => {
      openCommentDialog({ title: localized('AI comments for {label}', { label }), kind, list, label, onChange: () => {
        showCount();
        drawDecision();
      } });
    } });
    function showCount() {
      button.replaceChildren(h('span', {}, caption), list.length ? ` ${list.length}` : '');
      button.classList.toggle('has-cm', list.length > 0);
    }
    showCount();
    return button;
  }

  // ---------- Files ----------
  function drawFiles() {
    return [
      h('div', { class: 'list-row' }, h('b', { class: 'grow' }, localized('References (linked from their original locations)')),
        h('button', { class: 'mini add', title: localized('Browse files and folders, enter a path, or sort the list'), onclick: () => pickHere(fav.last?.path) }, localized('📂 Choose files and folders'))),
      h('div', { class: 'nm-favhead list-row' }, h('b', { class: 'muted' }, localized('Frequent folders')),
        h('span', { class: 'muted nm-help2' }, localized('📌 Pinned folders. ✨ Folders used at least three times. Click a folder to browse it.')),
        h('button', { class: 'mini', title: localized('Choose a folder to pin'), onclick: () => registerFolder() }, localized('+ Pin…'))),
      h('div', { class: 'nm-chips' },
        fav.pinned.map((f) => h('span', { class: 'nm-chip pin', title: f.path },
          h('button', { class: 'linklike', onclick: () => pickHere(f.path) }, '📌 ' + f.name),
          h('button', { class: 'nm-x', title: localized('Unpin'), onclick: () => unpin(f.path) }, '×'))),
        fav.auto.map((f) => h('span', { class: 'nm-chip auto', title: f.path },
          h('button', { class: 'linklike', onclick: () => pickHere(f.path) }, '✨ ' + f.name),
          h('button', { class: 'nm-x', title: localized('Remove from the list until used three more times'), onclick: () => hideAuto(f.path) }, '×'))),
        !fav.pinned.length && !fav.auto.length ? h('p', { class: 'muted' }, localized('Folders appear here as you use them.')) : null),
      files.length
        ? files.map((f) => h('div', { class: 'nm-file' },
          h('span', {}, f.kind === 'folder' ? '📁' : '📄'),
          h('span', { class: 'nm-fname' }, h('b', {}, f.name), h('span', { class: 'muted nm-path', title: f.path }, f.path)),
          h('span', { class: 'muted nm-badge' }, f.kind === 'folder' ? localized('Folder') : importable(f) ? localized('Importable') : localized('Reference')),
          commentButton(f.comments, localized('“{value}”', { value: f.name }), 'ref', icon('comment'), localized('Write an AI comment about this reference')),
          h('button', { class: 'mini', title: localized('Remove this reference link. The file stays in place.'), onclick: () => { files = files.filter((x) => x !== f); draw(); } }, localized('Delete'))))
        : h('p', { class: 'muted' }, localized('You can create a map with a title and optional AI comments.')),
    ];
  }

  // ---------- Method ----------
  function drawMethods() {
    return [
      h('div', { class: 'list-row' }, h('b', { class: 'grow' }, localized('Choose how to create the map')),
        commentButton(mapComments, localized('Entire map'), 'node', localized('💬 Comment on the entire map'), localized('Write an AI comment about the entire map'))),
      METHODS.map((m) => {
        const off = !!m.needsFile && !hasImportable();
        return h('label', { class: 'nm-method' + (method === m.id ? ' on' : '') + (off ? ' off' : ''), title: off ? localized('Choose a file ending in .md, .txt, .opml, .mm, or .json to use this option') : '' },
          h('input', { type: 'radio', name: 'nm-method', checked: method === m.id, disabled: off, onchange: () => { method = m.id; draw(); } }),
          h('span', {}, h('b', {}, m.label), h('span', { class: 'muted nm-help' }, m.help)));
      }),
      h('p', { class: 'muted nm-help' }, localized('Use 💬 to ask AI to build or organize the map. Review and send the comments after creating it.')),
    ];
  }

  function draw() {
    const focused = document.activeElement;
    const hadFocus = name.closest('.win')?.contains(focused);
    if (meta().needsFile && !hasImportable()) method = 'empty';
    fileBox.replaceChildren(...drawFiles().flat());
    methodBox.replaceChildren(...drawMethods().flat());
    drawDecision();
    if (hadFocus && !focused.isConnected) name.focus({ preventScroll: true });
  }

  function drawDecision() {
    const n = commentCount();
    setText(goBtn, n ? localized('Create map and review comments') : localized('Create map'), 'button');
    status.textContent = n ? tn('{count} AI comments to review and send after creation', n) : '';
  }

  // Wait until the new map is open in the browser, since the send dialog sends the comments of the open map
  const waitOpen = (map, rootId, ms = 4000) => new Promise((resolve) => {
    const t0 = Date.now();
    const tick = () => (S.ui.map === map && S.doc?.root?.id === rootId) || Date.now() - t0 > ms ? resolve() : setTimeout(tick, 50);
    tick();
  });

  async function run() {
    if (busy) return;
    const m = meta();
    const title = name.value.trim();
    if (!title) { notify(localized('Enter a map title'), 'warn'); name.focus(); return; }
    const imp = m.needsFile ? files.filter(importable) : [];
    if (m.needsFile && !imp.length) { notify(localized('Choose a .md, .txt, .opml, .mm, or .json file'), 'warn'); return; }
    busy = true; goBtn.disabled = true;
    try {
      // 1. Create the map. For an import, the first file becomes the new map, and the others are added below its
      // root.
      let made;
      if (m.needsFile) {
        const [first, ...rest] = imp;
        made = await act('import_data', { format: FORMAT[extOf(first.path)], path: first.path, mode: 'new', name: title });
        if (!made) return;
        if (made.resetRoles) notify(localized('For safety, AI does not follow the linked files of an imported map by itself. Choose their roles on the References tab.'), 'warn');
        for (const f of rest) if (!(await act('import_data', { format: FORMAT[extOf(f.path)], path: f.path, mode: 'append', map: made.map }))) notify(localized('Could not import {name}. The map will contain the other imported files.', { name: f.name }), 'warn');
      } else {
        made = await act('create_map', { name: title, title });
        if (!made) return;
      }
      const map = made.map ?? made.name, rootId = made.rootId;
      // 2. Link the files as references with the source role, and add their comments
      for (const f of files) {
        const ref = await act('add_ref', { map, path: f.path, role: 'source' });
        if (ref) for (const t of f.comments) await act('comment_node', { map, kind: 'ref', id: ref.id, text: t });
      }
      // 3. Add comments on the whole map to the root node
      for (const t of mapComments) await act('comment_node', { map, kind: 'node', id: rootId, text: t });
      await act('open_map', { name: map });
      close();
      const n = commentCount();
      if (n) {
        // Open the send dialog for the new map, with the instruction to create or organize its contents
        await waitOpen(map, rootId);
        notify(localized('Created {name}. Review and send your comments.', { name: map }), 'success');
        openSendDialog({ overall: (m.needsFile ? localized('This map was just imported. Use the linked sources and follow each request below to organize and update it. Ask with options when a decision is unclear.') : localized('This map was just created. Read the linked sources and build the map according to each request below. Ask with options if the organization or level of detail is unclear.')) });
      } else {
        notify(m.needsFile ? localized('Created {name} and imported {count} nodes', { name: map, count: made.nodes ?? '' }) : localized('Created {name}. Use 💬 to ask AI to fill it in.', { name: map }), 'success');
      }
    } finally { busy = false; goBtn.disabled = false; }
  }

  draw();
  loadFav();
  const dlg = openDialog({ cls: 'fb-dialog', title: localized('Create a new map'),
    note: localized('Enter a title and choose how to create the map. You can link references and add AI requests with 💬.'),
    hasDraft: () => Boolean(name.value.trim() || files.length || commentCount()), isBusy: () => busy,
    content: [h('div', { class: 'nm-body' },
      h('div', { class: 'nm-row' }, h('b', {}, localized('Map title')), name), fileBox, methodBox),
    h('div', { class: 'list-row nm-foot' }, status, h('button', { onclick: () => close() }, localized('Cancel')), confirmAction(goBtn))] });
  close = dlg.close;
  name.focus();
}

/**
 * Open the screen for creating a map.
 * pickFirst (import) first opens the dialog for choosing files, and does nothing if canceled.
 */
export async function openNewMap({ pickFirst = false } = {}) {
  if (!pickFirst) { wizard([]); return; }
  const files = await askItems(null, localized('Choose files to import'));
  if (files.length) wizard(files);
}

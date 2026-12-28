// References (browser part): the References tab of the left panel, with the files and folders linked to the map and
// requests to AI about them.
// Files stay where they are. AI agents learn the list from the attached state (<mindmap-state>) and list_refs,
// and read them according to their role (README, skill, source). Before an AI changes a file, a backup goes to
// backups/ (an app function).
// Internal files in maps/<map name>.data/ use the same cards at the end of the list. Giving one the README, skill, or
// source role moves it under
// that heading with an "internal" mark. Creating, editing, renaming, deleting, and listing the nodes that use a file
// come from service('files')
// of plugins/files/, so those buttons are missing while that plugin is off.
// Tools and attached state for AI agents are in server.js. In maps where the plugin is off, the tab is missing but
// the data stays.
import { editInPlace } from '/app/inline.js';
import { openFileDialog } from '/app/filedialog.js';
import { askConfirm, openModal } from '/app/dialog.js';
import { sizeText as size } from '/app/filelist.js';
import { openLocalLink } from '/app/launch.js';
import { service } from '/app/core.js';
import { textFor } from '/shared/t.js';

const { t } = textFor(import.meta.url);

export default function (api) {
const { S, on, act, call, h, notify, fmtDate, actorLabel, targetActionParts, setUI } = api;

const roles = () => [
  ['readme', 'README', t('AI reads this before working on the map and reads it again after changes.')],
  ['skill', t('Skill'), t('Instructions AI reads and follows when a task matches the description.')],
  ['source', t('Source material'), t('Material to map or edit. AI reads it when requested.')],
];
const internalRole = () => ['internal', t('Internal files'), t('File under maps/<map-name>.data/, for features such as the HTML viewer. AI reads it when requested.')];
const roleTitle = (list) => list.map((x) => `${x[1]}: ${x[2]}`).join('\n');
// With plugins/runner/ on, there are also the program role, ▶ on cards, and sections for programs of this computer
// and past runs
const programFallback = () => ['program', t('Program'), t('A program used by External programs. Enable the extension to run it.')];
const runnerOf = () => service('runner');
/**
 * Role choices for external and internal files. Program is included when the runner plugin is on or the reference
 * already has that role.
 */
const rolesFor = (r, base) => { const rn = runnerOf(); return rn ? [...base, rn.role] : r.role === 'program' ? [...base, programFallback()] : base; };
let runnerSub = null, runnerSubOf = null;
const runnerParts = (r) => { const rn = runnerOf(); return r.role === 'program' && rn ? rn.cardParts(r) : { buttons: [], below: null }; };

// Tell the files plugin that this plugin is on. Its own tab is then hidden, and files are managed here.
// The dialog for running programs also uses the backup list (openBackups({ title, path, kind, internal })).
api.service('refs', { openBackups: (r) => openBackups(r) });
if (S.ui.leftTab === 'files') setUI({ leftTab: 'refs' });

let data = null, dataMap = null, users = new Map(), loading = false, redrawTab = () => {}, draft = '';
// Do not redraw while text in a card is being edited (name, description). Wait until editing ends.
// Redrawing would remove the field, and changes by AI agents and status updates of programs arrive at any time. The
// field for adding references keeps its text, so it is not affected.
let redrawPending = false;
const editingInTab = () => { const a = document.activeElement; return !!a?.closest?.('.ref-card, .ref-h') && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.isContentEditable); };
function rerender() {
  if (!editingInTab()) { redrawTab(); return; }
  if (redrawPending) return;
  redrawPending = true;
  document.activeElement.addEventListener('blur', () => { setTimeout(() => { redrawPending = false; rerender(); }, 0); }, { once: true });
}
async function load() {
  if (loading) return;
  loading = true;
  const map = S.ui.map, files = service('files');
  try {
    const [refs, fl] = await Promise.all([call('list_refs', { map }), files ? files.list(true).catch(() => null) : null]);
    data = refs; dataMap = map;
    users = new Map((fl?.files || []).map((f) => [f.path, f.users || []]));
  } catch (err) { data = []; dataMap = map; notify(err.message, 'error'); }
  loading = false;
  rerender();
}
// Reload when the map changes, keeping the current list until the new one arrives
on('doc', () => { if (S.ui.leftTab === 'refs') load(); else data = null; });
on('ui', (p) => { if (p && 'map' in p) data = null; });


// ---------- Requests to AI ----------
// The button for asking the AI and the existing comments come from plugins/comments/ (targetActionParts), and are
// missing while it is off.

// ---------- Adding ----------
async function addPaths(text) {
  const paths = String(text || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  let ok = 0;
  for (const p of paths) { const r = await act('add_ref', { map: S.ui.map, path: p }); if (r) ok++; }
  if (ok) notify(t('Linked {value1} references. Check whether each is a README, skill, or source material.', { value1: (ok) }), 'success');
  return ok;
}

/** Choose local files or folders and link them as references, using the shared dialog for choosing files. */
async function openBrowser(start) {
  const items = await openFileDialog({ title: t('Choose reference files or folders'), note: t('The references link to the files and folders in their current locations.'), start, ok: t('Add references') });
  if (!items?.length) return;
  if (await addPaths(items.map((i) => i.path).join('\n'))) await load();
}

/** List of backups, with restoring. */
async function openBackups(r) {
  let list;
  try { list = await call('list_backups', { path: r.path, limit: 100 }); } catch (err) { notify(err.message, 'error'); return; }
  let close = () => {};
  const restore = async (b) => {
    if (!(await askConfirm(t('Restore file from backup'), t('Restore this file to the selected backup.\n\n{value1}\nBackup saved: {value2}\n\nThe current file is also backed up so you can undo the restore.', { value1: (b.original), value2: (fmtDate(b.savedAt)) }), t('Restore this version')))) return;
    const x = await act('restore_backup', { id: b.id });
    if (x) { notify(t('Restored the backup'), 'success'); close(); load(); }
  };
  close = openModal(t('Backups of “{value1}”', { value1: (r.title) }), r.internal ? t('The app backs up internal files in backups/ before modifying or deleting them.') : t('Files are backed up to backups/ before AI edits them.'),
      h('div', { class: 'fb-list' }, list.length ? list.map((b) => h('div', { class: 'fb-row' },
        h('span', { class: 'grow' }, h('b', {}, fmtDate(b.savedAt)), ' ', r.kind === 'folder' ? h('span', {}, b.original.slice(r.path.length).replace(/^[\\/]/, '') + ' ') : null,
          h('span', { class: 'muted' }, `${actorLabel(b.by)} ${b.reason || ''} ${size(b.size)}`)),
        h('button', { class: 'mini', title: t('Open the backup. If blocked, show the reason.'), onclick: () => openLocalLink(b.backupPath, { title: t('Backup of “{value1}”', { value1: (r.title) }) }) }, t('Open')),
        h('button', { class: 'mini', title: t('Restore this version of the original file'), onclick: () => restore(b) }, t('Restore this version')),
      )) : [h('p', { class: 'muted' }, t('No backups yet.'))]));
}

// ---------- List ----------
/** Description field, shared by external and internal files. If empty, shows the automatic description with a label. */
function descButton(r) {
  const map = S.ui.map, desc = r.description || '';
  return h('button', { class: 'linklike ref-desc' + (desc ? '' : r.autoDescription ? ' auto' : ' empty'),
    title: (!desc && r.autoDescription ? t('Automatic: ') + (r.internal ? t('This description comes from the file type.') : t('This description comes from the file headings or content.')) : '') + t('Click to describe what this reference is and when AI should use it.'),
    onclick: (e) => { const i = editInPlace(e.currentTarget, { value: desc, placeholder: t('What is this reference and when should AI use it?'), onSave: (v) => act('update_ref', { map, id: r.id, description: v }) }); if (i) i.style.width = '100%'; } },
    desc || (r.autoDescription ? [h('span', { class: 'ref-auto-tag' }, t('Automatic')), r.autoDescription] : t('+ Describe the reference and when to use it')));
}
function roleSelect(r, list) {
  return h('select', { class: 'ref-role', title: roleTitle(list), onchange: (e) => act('update_ref', { map: S.ui.map, id: r.id, role: e.target.value }) },
    list.map(([v, l]) => h('option', { value: v, selected: r.role === v }, l)));
}

function card(r) {
  if (r.internal) return internalCard(r);
  const map = S.ui.map;
  const parts = targetActionParts({ kind: 'ref', id: r.id });
  const run = runnerParts(r);
  return h('div', { class: 'ref-card role-' + r.role + (r.exists ? '' : ' missing') },
    h('div', { class: 'list-row' },
      h('span', { class: 'ref-icon' }, r.kind === 'folder' ? '📁' : r.role === 'program' ? '⚙' : '📄'),
      h('button', { class: 'linklike grow ref-title', title: t('Click to change the display name'), onclick: (e) => editInPlace(e.currentTarget, { value: r.title, placeholder: t('Display name'), allowEmpty: false, onSave: (v) => act('update_ref', { map, id: r.id, title: v }) }) }, r.title),
      roleSelect(r, rolesFor(r, roles())),
      h('button', { class: 'mini', title: t('Remove the reference and keep the file'), onclick: async () => {
        if (await askConfirm(t('Remove reference'), t('Remove the reference “{value1}”?\nThe file will stay on disk.', { value1: (r.title) }), t('Remove reference'))) act('remove_ref', { map, id: r.id });
      } }, '×'),
    ),
    descButton(r),
    h('div', { class: 'ref-path', title: r.path }, h('bdi', {}, r.path)), // Show the end of the path (style.css)
    r.exists ? null : h('div', { class: 'ref-warn' }, r.unopened ? t('⚠ On a network location not opened yet. Choose Open if you trust it.') : t('⚠ The file or folder may have moved or been deleted.'), h('button', { class: 'mini', onclick: (e) => editInPlace(e.currentTarget, { value: r.path, placeholder: t('New path'), allowEmpty: false, onSave: (v) => act('update_ref', { map, id: r.id, path: v }) }) }, t('Update path'))),
    h('div', { class: 'list-row ref-btns' },
      h('span', { class: 'muted grow' }, r.exists ? [r.kind === 'file' ? size(r.size) + ' · ' : '', t('Modified '), fmtDate(r.mtime)] : ''),
      // Allowed files open in an app on this computer. For others, a dialog explains why not (app/launch.js).
      h('button', { class: 'mini', disabled: !r.exists && !r.unopened, title: r.kind === 'folder' ? t('Open in file manager') : t('Open in a desktop app. If blocked, show the reason.'),
        onclick: async () => { await (r.kind === 'folder' ? act('open_path', { path: r.path }) : openLocalLink(r.path, { title: r.title })); if (r.unopened) load(); } }, t('Open')),
      // For a file, open its folder with the file selected
      r.kind === 'file' ? h('button', { class: 'mini', disabled: !r.exists, title: t('Show the file in its containing folder'), onclick: () => act('open_path', { path: r.path, folder: true }) }, t('📁 Folder')) : null,
      h('button', { class: 'mini', title: t('View or restore backups saved before AI edits'), onclick: () => openBackups(r) }, t('Backups')),
      ...run.buttons,
      ...parts.buttons,
    ),
    run.below,
    parts.below,
  );
}

/**
 * Card of an internal file. Like external references, plus creating, editing, renaming, deleting, and the nodes that
 * use it.
 */
function internalCard(r) {
  const map = S.ui.map, files = service('files');
  const parts = targetActionParts({ kind: 'ref', id: r.id });
  const used = users.get(r.path) || [];
  const f = { path: r.path, users: used };
  const hasRecord = r.role !== 'internal' || !!r.description || !!r.comments?.length;
  const canFile = !!files && r.exists;
  const run = runnerParts(r);
  return h('div', { class: 'ref-card role-' + r.role + (r.exists ? '' : ' missing') },
    h('div', { class: 'list-row' },
      h('span', { class: 'ref-icon' }, r.role === 'program' ? '⚙' : /\.html?$/i.test(r.path) ? '🌐' : '📄'),
      h('button', { class: 'linklike grow ref-title', disabled: !canFile,
        title: canFile ? t('Click to rename the file (folder/name). If nodes use it, you can update their tag values too.') : r.path,
        onclick: (e) => editInPlace(e.currentTarget, { value: r.path, placeholder: t('folder/name'), allowEmpty: false, onSave: async (to) => { if (await files.rename(f, to)) load(); } }) },
        r.role !== 'internal' ? h('span', { class: 'ref-auto-tag', title: t('File in the map data folder (maps/<map-name>.data/)') }, t('Internal')) : null,
        // File name first, then the folder dimmed. Long names wrap instead of being cut.
        h('span', { class: 'ref-fname' }, r.path.split('/').pop()),
        r.path.includes('/') ? h('span', { class: 'ref-fdir' }, r.path.slice(0, r.path.lastIndexOf('/') + 1)) : null),
      roleSelect(r, rolesFor(r, [internalRole(), ...roles()])),
      r.exists
        ? (files ? h('button', { class: 'mini', title: t('Delete the file from disk after backing it up'),
          onclick: async () => { if (await files.remove(f, { extra: hasRecord ? t('\nThe role, description, and AI comments will also be removed.') : '' })) load(); } }, '×') : null)
        : h('button', { class: 'mini', title: t('Delete the remaining role, description, and comments'), onclick: async () => {
          if (await askConfirm(t('Delete internal file record'), t('Delete the role, description, and comments for “{value1}”?', { value1: (r.path) }), t('Delete'))) act('remove_ref', { map, id: r.id });
        } }, '×'),
    ),
    descButton(r),
    h('div', { class: 'ref-path', title: r.absPath }, h('bdi', {}, `maps/${map}.data/${r.path}`)),
    r.exists ? null : h('div', { class: 'ref-warn' }, t('⚠ The file may have been renamed or deleted. Its role, description, and comments are still recorded.')),
    h('div', { class: 'list-row ref-btns' },
      h('span', { class: 'muted grow' }, r.exists ? [size(r.size) + ' · ', t('Modified '), fmtDate(r.mtime)] : ''),
      canFile && files.isText(r.path) ? h('button', { class: 'mini', title: t('Edit the file here. Saving creates a backup.'), onclick: () => files.edit(r.path, { onSaved: load }) }, t('Edit…')) : null, // In the editor, the comment to AI is about this file, like the button on the card
      h('button', { class: 'mini', disabled: !r.exists, title: t('Open in a desktop app. If blocked, show the reason.'), onclick: () => openLocalLink(r.absPath, { title: r.title }) }, t('Open')),
      h('button', { class: 'mini', disabled: !r.exists, title: t('Show the file in its containing folder'), onclick: () => act('open_path', { path: r.absPath, folder: true }) }, t('📁 Folder')),
      h('button', { class: 'mini', title: t('View or restore backups from before edits or deletion'), onclick: () => openBackups({ ...r, path: r.absPath, kind: 'file' }) }, t('Backups')),
      ...run.buttons,
      ...parts.buttons,
    ),
    run.below,
    files ? (used.length
      ? h('div', { class: 'muted ref-users' }, t('Used by: '), used.map((u) => h('button', { class: 'linklike', title: t('Tag “{value1}”', { value1: (u.key) }), onclick: () => { api.select([u.id]); api.emit('cmd', { name: 'focus', id: u.id }); } }, u.text || t('(no text)'))))
      // The runner plugin shows on program cards which nodes have ▶, so leave out the "not used" line here, which
      // counts only tags of the file type
      : r.role === 'program' && runnerOf() ? null : h('div', { class: 'muted ref-users' }, t('Unused by nodes'))) : null,
    parts.below,
  );
}

function renderRefs(redraw) {
  redrawTab = redraw;
  if (data === null || dataMap !== S.ui.map) { load(); if (data === null || dataMap !== S.ui.map) return [h('p', { class: 'muted' }, t('Loading…'))]; }
  const files = service('files');
  // Keep unfinished text and the cursor if the list is redrawn while typing, for example after a change by an AI
  const hadFocus = document.activeElement?.classList?.contains('ref-add-input');
  const pathInput = h('textarea', { class: 'ref-add-input', rows: 2, value: draft, placeholder: t('Paste file or folder paths, one per line, and press Enter. In Windows, use Shift+right-click → Copy as path.'),
    oninput: (e) => { draft = e.target.value; },
    onkeydown: async (e) => { e.stopPropagation(); if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (await addPaths(e.target.value)) { draft = ''; e.target.value = ''; } } } });
  if (hadFocus) requestAnimationFrame(() => { pathInput.focus(); pathInput.selectionStart = pathInput.selectionEnd = pathInput.value.length; });
  const external = data.filter((r) => !r.internal);
  const runner = runnerOf();
  // Redraw the tab when the programs or run records change. Subscribe again after the plugin is reloaded.
  if (runner !== runnerSubOf) { runnerSub?.(); runnerSub = runner ? runner.subscribe(() => { if (S.ui.leftTab === 'refs') rerender(); }) : null; runnerSubOf = runner; }
  const byRole = [...roles(), runner ? runner.role : programFallback()].map(([role, label, help]) => [role, label, help, data.filter((r) => r.role === role)]);
  const internal = data.filter((r) => r.internal && r.role === 'internal');
  const [, internalName, internalHelp] = internalRole();
  const showInternal = !!files || internal.length;
  return [
    h('p', { class: 'muted' }, t('Link reference files and folders from their original locations. AI uses each reference according to its role.') + (files ? t('Internal files live under maps/{value1}.data/.', { value1: (S.ui.map) }) : '')),
    h('div', { class: 'ref-add' }, pathInput,
      h('div', { class: 'btns' },
        h('button', { onclick: async () => { if (await addPaths(pathInput.value)) { draft = ''; pathInput.value = ''; } } }, t('+ Add')),
        h('button', { title: t('Browse folders on this computer'), onclick: () => openBrowser(external.length ? external.at(-1).path.replace(/[\\/][^\\/]*$/, '') : null) }, t('📂 Browse')),
        files ? h('button', { title: t('Create a file in the map data folder (maps/{value1}.data/)', { value1: (S.ui.map) }), onclick: () => files.create(() => load()) }, t('+ New file')) : null)),
    data.length ? null : h('p', { class: 'muted' }, t('No references yet.')),
    byRole.map(([role, label, help, list]) => (list.length ? [
      h('h3', { class: 'ref-h role-' + role, title: help }, label, ` (${list.length})`, h('span', { class: 'ref-help' }, help)),
      list.map(card),
    ] : null)),
    showInternal ? [
      h('h3', { class: 'ref-h role-internal', title: internalHelp }, internalName, ` (${internal.length})`, h('span', { class: 'ref-help' }, internalHelp),
        h('button', { class: 'mini ref-h-btn', title: t('Refresh files changed elsewhere'), onclick: () => load() }, t('Refresh'))),
      internal.length ? internal.map(card) : h('p', { class: 'muted' }, files ? t('No internal files yet. Click + New file to create one.') : t('No internal files yet.')),
    ] : null,
    runner ? runner.sections() : null,
    data.length ? h('p', { class: 'muted' }, t('Roles guide AI. README is read before work. Skills are read for matching tasks. Source material is used when requested. ') + (runner ? t('Programs run with ▶ when External programs is enabled. ') : '') + t('Internal files live in the map data folder. Changing a role moves the file under that heading. Use 💬 Ask AI to draft a request and 💬 Send comments to send the drafts. The app keeps a backup before AI edits a file.')) : null,
  ];
}

api.leftTab({ id: 'refs', label: t('References'), after: 'groups', title: t('This map’s references and internal files. AI reads them according to their roles.'), render: renderRefs });
}

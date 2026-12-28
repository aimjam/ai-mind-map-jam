// Opens files of node links, references, and backups (server part: server/core/launch.js)
// - Only types (extensions) allowed in the section for opening files on the Display tab open in an app (shortcuts and
// batch files are launched). The confirmation, on by default, shows the location first
// - For files that cannot be opened, the dialog explains why and offers to show them in their folder
// - With the switch off, no file is opened. Folder links always open in the file manager
// - Only the browser can change the settings and open files (AI tool calls cannot)
import { S, h, on, emit, call, act, notify } from '/app/core.js';
import { cleanLink, webLink, isLocalLink, linkIsImage, linkIsExec, linkExt, linkName, MACRO_EXTS, DEFAULT_OPEN_EXTS } from '/shared/model.js';
import { openDialog } from '/app/dialog.js';
import { confirmAction } from '/app/window.js';
import { textFor } from '/shared/t.js';

const { t: localized } = textFor(import.meta.url);

let settings = { enabled: true, confirm: true, exts: [...DEFAULT_OPEN_EXTS], knownExts: [] };
/** Current settings (defaults before loading) */
export const launchSettings = () => settings;

async function load() {
  try { settings = await call('get_launch_settings'); emit('launch', settings); } catch (err) { console.error(err); }
}
on('hello', load); // Load again on every connection, also after a server restart
if (S.connected) load();

/** Change the settings (possible only from the browser) */
export async function saveLaunchSettings(patch) {
  const r = await act('set_launch_settings', patch);
  if (r) { settings = r; emit('launch', settings); }
  return r;
}

/** Open a web link in a new tab. Links that would run code are not opened. */
export function openWebLink(link) {
  const url = webLink(link);
  if (url) window.open(url, '_blank', 'noopener,noreferrer');
  else notify(localized('This kind of link cannot be opened: {link}', { link: cleanLink(link).slice(0, 80) }), 'warn');
}

const unsupportedShortcut = (p) => !!S.platform && S.platform !== 'win32' && linkExt(p) === '.lnk';

/** Whether a click opens this link (file): the switch is on and the type is allowed */
export const canLaunch = (link) => { const p = cleanLink(link); const ext = linkExt(p); return !!p && isLocalLink(p) && !!ext && !unsupportedShortcut(p) && settings.enabled && settings.exts.includes(ext); };
/** Whether the file has an extension but does not open because its type is not allowed. Its mark on the map is dimmed */
export const isBlockedFile = (link) => { const p = cleanLink(link); return !!p && isLocalLink(p) && !!linkExt(p) && !canLaunch(p); };

/** Icon of a local link (shared by nodes on the map and the Files view) */
export const linkIcon = (link) => (!linkExt(link) ? '📁' : linkIsImage(link) ? '🖼' : canLaunch(link) && linkIsExec(link) ? '▶️' : '📄');

/**
 * Click on a local link (file or folder), a reference, or a backup.
 * Allowed files open as set. Files that cannot be opened always show the dialog. Folders open in the file manager.
 */
export async function openLocalLink(link, { title = '', textActions = null } = {}) {
  const p = cleanLink(link);
  if (!isLocalLink(p)) return;
  const info = await call('resolve_path', { path: p }).catch(() => null);
  if (info?.kind === 'folder') return act('open_path', { path: p });
  if (canLaunch(p)) return settings.confirm || textActions ? confirmLaunch(p, title, '', textActions) : launch(p);

  const ext = linkExt(p) || localized('No file extension');
  const reason = unsupportedShortcut(p) ? localized('Windows shortcuts can only be opened on Windows.') : settings.enabled
    ? localized('{value1} is outside the allowed list under Display → Open files.', { value1: (ext) })
    : localized('Open linked files is turned off in the Display tab.');
  return confirmLaunch(p, title, reason, textActions);
}

const launch = (p) => act('launch_path', { path: p }).then((r) => r && notify(localized('Opened: ') + linkName(p), 'success'));

/**
 * Confirmation before opening: shows the location, and the target of a shortcut. The warning is stronger for
 * executable types and types that can contain macros
 */
function confirmLaunch(p, title, reason, textActions) {
  const exec = linkIsExec(p), macro = MACRO_EXTS.includes(linkExt(p));
  const blocked = !!reason;
  const target = h('div', { class: 'lc-target muted' }, !unsupportedShortcut(p) && linkExt(p) === '.lnk' ? localized('Finding the shortcut target…') : '');
  const close = () => dlg?.close();
  const go = () => { close(); launch(p); };
  const openButton = blocked
    ? h('button', { class: 'lc-disabled', disabled: true, 'aria-describedby': 'lc-blocked-reason' }, localized('Open'))
    : confirmAction(h('button', { onclick: go }, exec && !macro ? localized('▶ Run') : localized('Open')));
  const dialogTitle = blocked ? localized('Cannot open this file') : exec ? (macro ? localized('⚠ Open a file that can contain macros?') : localized('⚠ Run this file?')) : localized('Open this file?');
  // This confirmation must be answered first, so it covers the background (modal in app/window.js)
  const dlg = openDialog({ id: 'launch-confirm', cls: 'lc-body', modal: true, title: dialogTitle,
    content: [
      title ? h('div', { class: 'lc-row' }, h('span', { class: 'lc-k' }, localized('Node')), h('span', { class: 'lc-node' }, title)) : null,
      h('div', { class: 'lc-row' }, h('span', { class: 'lc-k' }, localized('File')), h('code', { class: 'lc-path' }, p)),
      target,
      blocked ? h('p', { id: 'lc-blocked-reason', class: 'lc-note' }, reason)
        : h('p', { class: 'muted lc-note' }, (exec ? localized('This file type can run programs. ') : '') + localized('Open files only if you recognize the file and its location. AI and imported maps can change links. ') + (textActions ? '' : localized('You can turn off this confirmation under Display → Open files.'))),
      h('div', { class: 'btns' },
        textActions ? h('button', { onclick: () => { close(); textActions.preview(); } }, localized('Preview as text')) : null,
        textActions ? h('button', { onclick: textActions.copy }, localized('Copy text')) : null,
        h('button', { onclick: () => { close(); act('open_path', { path: p, folder: true }); } }, localized('📁 Show in folder')),
        h('button', { onclick: close }, localized('Cancel')),
        openButton)] });
  if (dlg && !unsupportedShortcut(p) && linkExt(p) === '.lnk') {
    call('shortcut_target', { path: p }).then((t) => {
      if (!t || !t.target) { target.textContent = localized('Could not read the shortcut target'); return; }
      target.replaceChildren(
        h('div', { class: 'lc-row' }, h('span', { class: 'lc-k' }, localized('Target')), h('code', { class: 'lc-path' }, t.target + (t.args ? ' ' + t.args : ''))),
        t.workDir ? h('div', { class: 'lc-row' }, h('span', { class: 'lc-k' }, localized('Working folder')), h('code', { class: 'lc-path' }, t.workDir)) : '');
      target.classList.remove('muted');
    }).catch(() => { target.textContent = localized('Could not read the shortcut target'); });
  }
}

// Dialog of this app for choosing files and folders. It works much like the standard Windows dialog.
// - List: name, modification date, type, and size. Clicking a heading sorts the list (folders always come first)
// - Click selects, Ctrl adds or removes, Shift selects a range, and a double-click opens a folder (or chooses a file
// and finishes)
// - Up, starting places, and a path field (full path, or relative to the current folder; files and folders are
// recognized automatically)
// - Enter in the path field selects the item and moves to its place
// - Frequent folders: look and work as in the creation screen (📌 registered, ✨ automatic, × removes, and a button
// registers more)
// Result: array of the chosen items ({path, name, kind}), or null if canceled.
// mode: 'both' (files and folders), 'file', or 'folder'. Folders can always be opened, but only items of the mode can
// be chosen.
import { call, h, keyHints, notify } from '/app/core.js';
import { fileCells, fileHead, sortFiles } from '/app/filelist.js';
import { openDialog } from '/app/dialog.js';
import { confirmAction } from '/app/window.js';
import { textFor } from '/shared/t.js';

const { t } = textFor(import.meta.url);

const keyOf = (p) => String(p).toLowerCase();

// register: false is for the dialog that chooses a frequent folder. It offers no further registration, so that
// dialogs do not pile up
export function openFileDialog({ title = t('Choose files or folders'), note = '', mode = 'both', start = null, ok = t('Add'), register = true } = {}) {
  return new Promise((resolve) => {
    let cur = null, res = null, sort = { key: 'name', dir: 1 }, anchor = -1, hit = null;
    let resolving = false;
    let fav = { pinned: [], auto: [], last: null };
    const picked = new Map();
    const selectable = (e) => mode === 'both' || e.kind === mode;
    const pickOf = (e) => ({ path: e.path, name: e.name, kind: e.kind });

    // Open with the common dialog (app/dialog.js), and return the result when it closes (null for cancel, Esc, or an
    // outside click)
    let result = null, d = null;
    const finish = (val) => { result = val; d?.close(); };

    async function listFav() { try { return await call('list_folders'); } catch { return fav; } }

    /**
     * Move to a folder. record: record it only if the user opened it (for automatic frequent folders). hitPath: file
     * to point out after moving
     */
    async function go(p, { record = false, hitPath = null } = {}) {
      let r;
      try { r = await call('browse_files', { path: p || undefined }); } catch (err) { notify(err.message, 'error'); return; }
      res = r; cur = r.path; hit = hitPath; anchor = -1;
      if (record && cur) { try { await call('touch_folder', { path: cur }); } catch { /* A failed record must not disturb the work */ } fav = await listFav(); }
      draw();
      listBox.querySelector('.fd-row.hit')?.scrollIntoView({ block: 'center' });
    }

    /** Sorted list, so that rendering and click positions use the same order */
    const sorted = () => sortFiles(res?.entries || [], sort);

    function clickRow(e, i, ev) {
      if (!selectable(e)) return;
      const k = keyOf(e.path);
      if (ev.shiftKey && anchor >= 0) {
        const list = sorted();
        const a = Math.min(anchor, i), b = Math.max(anchor, i);
        if (!ev.ctrlKey && !ev.metaKey) picked.clear();
        for (let j = a; j <= b; j++) if (selectable(list[j])) picked.set(keyOf(list[j].path), pickOf(list[j]));
      } else if (ev.ctrlKey || ev.metaKey) {
        if (picked.has(k)) picked.delete(k); else picked.set(k, pickOf(e));
        anchor = i;
      } else {
        picked.clear(); picked.set(k, pickOf(e)); anchor = i;
      }
      draw();
    }

    function dblRow(e) {
      if (e.kind === 'folder') { go(e.path, { record: true }); return; }
      if (!selectable(e)) return;
      finish([pickOf(e)]);
    }

    /** Path field: select the entered item and move to its place (the folder itself, or the folder that contains the file) */
    async function submitPath() {
      const raw = pathInput.value.trim();
      if (!raw || resolving) return;
      resolving = true;
      try { await pickPath(raw); } finally { resolving = false; }
    }
    async function pickPath(raw) {
      let r;
      try { r = await call('resolve_path', { path: raw, base: cur || undefined }); } catch (err) { notify(err.message, 'error'); return; }
      if (!r.exists) { notify(t('Path not found: {value1}', { value1: (raw) }), 'error'); return; }
      const item = { path: r.path, name: r.name, kind: r.kind };
      if (selectable(item)) { picked.set(keyOf(item.path), item); pathInput.value = ''; }
      else notify(mode === 'folder' ? t('Choose a folder here') : t('Choose a file here'), 'warn');
      if (r.kind === 'folder') await go(r.path, { record: true });
      else await go(r.parent, { hitPath: r.path });
    }

    /** Register or remove a frequent folder, as in the creation screen */
    let registering = false; // Do not open the registration dialog again while it is open, so that overlapping dialogs do not darken the screen
    async function registerFolder() {
      if (registering) return;
      registering = true;
      try {
        const f = (await openFileDialog({ title: t('Choose a folder to add to favorites'), mode: 'folder', start: cur, ok: t('Add to favorites'), register: false }))?.[0];
        if (!f) return;
        try { await call('pin_folder', { path: f.path, on: true }); } catch (err) { notify(err.message, 'error'); }
        fav = await listFav(); draw();
      } finally { registering = false; }
    }
    async function unpin(p) { try { await call('pin_folder', { path: p, on: false }); } catch (err) { notify(err.message, 'error'); } fav = await listFav(); draw(); }
    async function hideAuto(p) { try { await call('hide_folder', { path: p }); } catch (err) { notify(err.message, 'error'); } fav = await listFav(); draw(); }

    // ---------- Parts ----------
    const pathInput = h('input', { class: 'grow fd-path', placeholder: t('Full path or path relative to the current folder'),
      onkeydown: (e) => {
        if (e.key !== 'Enter' || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || e.isComposing || e.keyCode === 229) return;
        e.preventDefault(); submitPath();
      } });
    const upBtn = h('button', { class: 'mini', title: t('Go to the parent folder'), onclick: () => go(res?.parent || '') }, t('↑ Up'));
    const startBtn = h('button', { class: 'mini', title: t('Show drives and favorite folders'), onclick: () => go('') }, t('Home'));
    const curLabel = h('span', { class: 'muted fd-cur' });
    const favChipsBox = h('div', { class: 'nm-chips' });
    const heads = h('div', { class: 'fd-row fd-head' });
    const listBox = h('div', { class: 'fd-list' });
    const pickedBox = h('div', { class: 'fd-picked' });
    const countText = h('span', { class: 'muted grow' });
    const confirmBtn = h('button', { onclick: () => finish([...picked.values()]) }, ok);

    /** Frequent folders as in the creation screen (heading, description, register button, and chips with a name and ×) */
    function favChips() {
      const chip = (f, pinned) => h('span', { class: 'nm-chip ' + (pinned ? 'pin' : 'auto'), title: f.path },
        h('button', { class: 'linklike', title: f.path, onclick: () => go(f.path, { record: true }) }, (pinned ? '📌 ' : '✨ ') + f.name),
        h('button', { class: 'nm-x', title: pinned ? t('Remove from favorites') : t('Hide from the list. It reappears after three more uses.'), onclick: () => (pinned ? unpin(f.path) : hideAuto(f.path)) }, '×'));
      return [...fav.pinned.map((f) => chip(f, true)), ...fav.auto.map((f) => chip(f, false))];
    }
    function row(e, i) {
      const k = keyOf(e.path);
      const cls = 'fd-row' + (picked.has(k) ? ' on' : '') + (e.kind === 'folder' ? ' dir' : '') + (hit && keyOf(hit) === k ? ' hit' : '') + (selectable(e) ? '' : ' dim');
      return h('div', { class: cls, title: e.path, onclick: (ev) => clickRow(e, i, ev), ondblclick: () => dblRow(e) },
        fileCells(e));
    }
    function pickedChips() {
      if (!picked.size) return [h('span', { class: 'muted' }, t('Click an item in the list or enter its path to select it.'))];
      return [...picked.values()].map((f) => h('span', { class: 'nm-chip pin', title: f.path },
        (f.kind === 'folder' ? '📁 ' : '📄 ') + f.name,
        h('button', { class: 'nm-x', title: t('Remove from selection'), onclick: () => { picked.delete(keyOf(f.path)); draw(); } }, '×')));
    }

    function draw() {
      const focused = document.activeElement;
      const hadFocus = d?.w.contains(focused);
      upBtn.disabled = !cur;
      curLabel.textContent = cur ? t('Location: ') + cur : t('Location: Home (drives and favorites)');
      curLabel.title = cur || '';
      favChipsBox.replaceChildren(...favChips());
      heads.replaceChildren(...fileHead(sort, (s) => { sort = s; draw(); }));
      if (!res) listBox.replaceChildren(h('p', { class: 'muted' }, t('Loading…')));
      else {
        const list = sorted();
        listBox.replaceChildren(...(list.length ? list.map((e, i) => row(e, i)) : [h('p', { class: 'muted' }, t('This folder is empty'))]));
      }
      pickedBox.replaceChildren(...pickedChips());
      countText.textContent = t('Selected: {value1}', { value1: (picked.size) });
      confirmBtn.disabled = picked.size === 0;
      if (hadFocus && !focused.isConnected) d.w.focus({ preventScroll: true });
    }

    d = openDialog({ cls: 'fd-dialog', title, note, onClose: () => resolve(result),
      hasDraft: () => Boolean(picked.size || pathInput.value.trim()), isBusy: () => resolving || registering, content: [
      h('div', { class: 'list-row' }, upBtn, startBtn),
      h('div', { class: 'list-row' }, pathInput),
      keyHints([['Enter', t('Open or select the path you entered')]]),
      h('div', { class: 'nm-favhead list-row' }, h('b', { class: 'muted' }, t('Favorite folders')),
        h('span', { class: 'muted nm-help2' }, t('📌 Pinned folders / ✨ Folders used at least three times. Click a folder to open it.')),
        register ? h('button', { class: 'mini', title: t('Choose a folder to add to favorites'), onclick: () => registerFolder() }, t('+ Add to favorites…')) : null),
      favChipsBox,
      h('div', { class: 'list-row' }, curLabel),
      heads, listBox, pickedBox,
      h('div', { class: 'list-row nm-foot' }, countText, h('button', { onclick: () => finish(null) }, t('Cancel')), confirmAction(confirmBtn))] });
    draw();
    pathInput.focus();
    (async () => {
      fav = await listFav();
      await go(start || fav.last?.path || null);
    })();
  });
}

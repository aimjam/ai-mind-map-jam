// Map files (server part): manages the files in the data folder maps/<map name>.data/ (list, read, write, rename,
// delete).
// - Never touches anything outside the data folder. Before writing or deleting, makes a backup (backups/), as for
// references (restore with list_backups / restore_backup)
// - The value of a file tag is the path in the data folder, such as html/progress.html. Renaming also updates these
// values (undo restores only the tag values, not the file name)
// - The records of internal files on the references tab (plugins/refs/, internal in doc.refs) follow renames and
// deletions
// - The files are in Git and restored with the map. Large files and imported external data do not belong here (use
// state/ or references)
import fs from 'node:fs';
import path from 'node:path';
import { textFor, localizedError } from '../../shared/t.js';
import { EMBED_TAG } from '../../shared/reserved.js';

const { t } = textFor(import.meta.url);

export default function (api) {
  const { walk, internalRef, internalRefId } = api.model;
  const { backupFile } = api.files;
  const S = { type: 'string' };
  const MAX = 5e6;
  const utf8 = new TextDecoder('utf-8', { fatal: true }); // Checks whether the contents can be read as UTF-8 (an error otherwise)
  const dirOf = (map) => path.join(api.root, 'maps', map + '.data');
  /**
   * Check a path in the data folder and return the location of the file (paths leading outside and empty names are
   * errors)
   */
  const fileOf = (map, rel) => {
    const r = String(rel || '').trim().replace(/\\/g, '/').replace(/^\/+/, '');
    if (!r || r.split('/').some((x) => x === '..' || x === '')) throw localizedError(t('Enter a valid path inside maps/<map-name>.data/, such as html/progress.html: {value1}', { value1: rel }));
    if (/[<>:"|?*]/.test(r)) throw localizedError(t('The file name contains invalid characters (< > : " | ? *): {value1}', { value1: rel }));
    return { rel: r, abs: path.join(dirOf(map), ...r.split('/')) };
  };
  /** After moving or deleting a file, remove folders that became empty, up to and including the data folder */
  const pruneDirs = (map, abs) => {
    const top = path.dirname(dirOf(map));
    for (let d = path.dirname(abs); d.length > top.length && d.startsWith(dirOf(map)); d = path.dirname(d)) {
      try { if (fs.readdirSync(d).length) break; fs.rmdirSync(d); } catch { break; }
    }
  };
  /** Tags whose values can be paths: those of the file type, and the HTML tag, which also accepts a file name */
  const fileKeys = (doc) => [...new Set([EMBED_TAG.html, ...Object.entries(doc.schema?.attrs || {}).filter(([, d]) => d?.type === 'file').map(([k]) => k)])];
  /** Nodes that use the file (same value in a tag of the file type) [{ id, text, key }] */
  const usersOf = (doc, rel) => {
    const keys = fileKeys(doc), out = [];
    walk(doc.root, (n) => { for (const k of keys) if (n.meta?.attrs?.[k] === rel) out.push({ id: n.id, text: String(n.text || '').split('\n')[0].slice(0, 60), key: k }); });
    return out;
  };

  api.tool({
    name: 'list_files', description: t('List internal files for this map, including relative paths, size, and nodes that reference each file.'),
    params: {},
    run: (doc, _a, ctx) => {
      const base = dirOf(ctx.map), out = [];
      (function rec(d, pre) {
        let ents = [];
        try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
        for (const e of ents.sort((a, b) => a.name.localeCompare(b.name, 'ja'))) {
          const rel = pre ? pre + '/' + e.name : e.name;
          if (e.isDirectory()) { rec(path.join(d, e.name), rel); continue; }
          const st = fs.statSync(path.join(d, e.name));
          out.push({ path: rel, size: st.size, mtime: new Date(st.mtimeMs).toISOString(), users: usersOf(doc, rel) });
        }
      })(base, '');
      return { dir: base, files: out };
    },
  });
  api.tool({
    name: 'read_file', description: t('Read an internal UTF-8 text file by relative path.'),
    params: { path: S }, required: ['path'],
    run: (_doc, a, ctx) => {
      const f = fileOf(ctx.map, a.path), st = fs.statSync(f.abs, { throwIfNoEntry: false });
      if (!st) throw localizedError(t('File not found: {value1}', { value1: f.rel }));
      if (st.size > MAX) throw localizedError(t('File exceeds the 5 MB limit: {value1}', { value1: f.rel }));
      const buf = fs.readFileSync(f.abs);
      const bom = buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
      let text;
      // Do not open files that are not UTF-8, such as Shift_JIS batch files, because reading and saving would damage
      // them
      try { text = utf8.decode(bom ? buf.subarray(3) : buf); } catch { throw localizedError(t('“{value1}” is not UTF-8. Edit it in an app that supports its encoding, such as Shift_JIS.', { value1: f.rel })); }
      return { path: f.rel, text: text.replace(/\r\n/g, '\n'), mtime: st.mtimeMs, ...(bom ? { bom: true } : {}), ...(text.includes('\r\n') ? { crlf: true } : {}) };
    },
  });
  api.tool({
    name: 'write_file', description: t('Create or update an internal file. Existing files are backed up before changes.'),
    params: { path: S, text: S, create: { type: 'boolean' } }, required: ['path'],
    run: (_doc, a, ctx) => {
      const f = fileOf(ctx.map, a.path), exists = fs.existsSync(f.abs);
      if (a.create && exists) throw localizedError(t('A file with this name already exists: {value1}', { value1: f.rel }));
      let text = String(a.text ?? '');
      if (text.length > MAX) throw localizedError(t('File exceeds the 5 MB limit'));
      // Keep the form of the original file: BOM and line breaks (CRLF). New PowerShell scripts get a BOM
      let bom = !exists && /\.(ps1|psm1|psd1)$/i.test(f.rel), crlf = false;
      if (exists) {
        const old = fs.readFileSync(f.abs);
        bom = old.length >= 3 && old[0] === 0xef && old[1] === 0xbb && old[2] === 0xbf;
        crlf = old.includes('\r\n');
        backupFile(f.abs, { by: ctx.actor, reason: t('Before overwriting an internal file').in(ctx.locale) });
      }
      text = text.replace(/^﻿/, '');
      if (crlf) text = text.replace(/\r?\n/g, '\r\n');
      fs.mkdirSync(path.dirname(f.abs), { recursive: true });
      fs.writeFileSync(f.abs, (bom ? '﻿' : '') + text);
      return { path: f.rel, created: !exists, ...(bom ? { bom: true } : {}), ...(crlf ? { crlf: true } : {}) };
    },
  });
  api.tool({
    name: 'rename_file', mutates: true, description: t('Rename an internal file. If it is referenced by tags, use updateTags to specify whether those references change.'),
    params: { from: S, to: S, updateTags: { type: 'boolean' } }, required: ['from', 'to'],
    run: (doc, a, ctx) => {
      const from = fileOf(ctx.map, a.from), to = fileOf(ctx.map, a.to);
      if (!fs.existsSync(from.abs)) throw localizedError(t('File not found: {value1}', { value1: from.rel }));
      if (fs.existsSync(to.abs)) throw localizedError(t('A file with this name already exists: {value1}', { value1: to.rel }));
      const users = usersOf(doc, from.rel);
      if (users.length && typeof a.updateTags !== 'boolean') throw localizedError(t('Tags on {value1} nodes reference this file ({value2}). Specify whether to update them with updateTags: true or false. AI must ask the user before choosing.', { value1: users.length, value2: users.slice(0, 3).map((u) => u.text).join(' / ') }));
      fs.mkdirSync(path.dirname(to.abs), { recursive: true });
      fs.renameSync(from.abs, to.abs);
      pruneDirs(ctx.map, from.abs);
      const fix = users.length && a.updateTags;
      if (fix) walk(doc.root, (n) => { for (const u of users) if (u.id === n.id) n.meta.attrs[u.key] = to.rel; });
      const rec = internalRef(doc, from.rel);
      if (rec) { rec.path = to.rel; rec.id = internalRefId(to.rel); rec.title = to.rel; }
      return { from: from.rel, to: to.rel, updatedNodes: fix ? users.length : 0, ...(users.length && !fix ? { note: t('Tags on {value1} nodes still use the previous file name', { value1: (users.length) }).in(ctx.locale) } : {}) };
    },
  });
  api.tool({
    name: 'delete_file', mutates: true, description: t('Back up and delete an internal file. Referenced files require force:true.'),
    params: { path: S, force: { type: 'boolean' } }, required: ['path'],
    run: (doc, a, ctx) => {
      const f = fileOf(ctx.map, a.path);
      if (!fs.existsSync(f.abs)) throw localizedError(t('File not found: {value1}', { value1: f.rel }));
      const users = usersOf(doc, f.rel);
      if (users.length && !a.force) throw localizedError(t('This file is used by {value1} nodes ({value2})', { value1: users.length, value2: users.slice(0, 3).map((u) => u.text).join(' / ') }));
      const b = backupFile(f.abs, { by: ctx.actor, reason: t('Before deleting an internal file').in(ctx.locale) });
      fs.unlinkSync(f.abs);
      pruneDirs(ctx.map, f.abs);
      const rec = internalRef(doc, f.rel);
      if (rec) { doc.refs = doc.refs.filter((x) => x !== rec); if (!doc.refs.length) delete doc.refs; }
      return { deleted: f.rel, backupId: b.id || null, users: users.length };
    },
  });
}

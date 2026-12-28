// References (server part): tools for AI agents and the attached state for files and folders linked to the map, which
// stay where they are.
// - Tools (list_refs, read_ref, add_ref, update_ref, move_ref, remove_ref) are called by their own names (expose).
// They fail in maps where the plugin is off, but the data in doc.refs stays.
// - Internal files: files in maps/<map name>.data/ are also listed, with the internal role by default.
// The list is read from the folder each time. doc.refs records { internal: true, path } only for files with a role,
// description, or comment
// (ID: "file:" + path, see internalRef in shared/model.js). plugins/files/ creates, renames, and deletes the files.
// - map.refs of get_state (api.stateInfo): only the needed fields, to keep it small for AI agents. Internal files are
// just counted, except those with a role or description.
// - State attached for AI agents (api.context): the full list only the first time in an AI session and when it
// changes, otherwise one line.
// The contents of README references are attached the first time and after changes, like CLAUDE.md.
// server/core/refs.js in the app (api.files) resolves paths and reads files. Backups (backups/) are also part of the
// app.
import fs from 'node:fs';
import path from 'node:path';
import { textFor, localizedError } from '../../shared/t.js';

const { t } = textFor(import.meta.url);

export default function (api) {
  const { resolvePath, refStatus, statOf, guessRole, listFolder, readText, samePath, isInside, ROLES: BASE_ROLES } = api.files;
  const { ulid, internalRef, internalRefId } = api.model;
  const S = { type: 'string' }, N = { type: 'number' };
  const ROLES = [...BASE_ROLES, 'internal'];
  const ROLE_NAMES = { skill: t('Skill'), source: t('Source material'), internal: t('Internal files'), program: t('Program') };
  const roleName = (locale, role) => Object.hasOwn(ROLE_NAMES, role) ? ROLE_NAMES[role].in(locale) : role === 'readme' ? 'README' : role;

  const refsOf = (doc) => (Array.isArray(doc.refs) ? doc.refs : []); // Read only. Does not add an empty entry to maps without references.
  const dataDir = (map) => path.join(api.root, 'maps', map + '.data');
  const extLabel = (rel, locale) => { const e = path.extname(rel).slice(1).toUpperCase(); return e ? t('{value1} file', { value1: (e) }).in(locale) : t('file').in(locale); };

  // ---------- Internal files ----------
  /** Files in the data folder combined with their records. A record without a file has exists: false. */
  function internalViews(doc, map, locale) {
    if (!map) return [];
    const dir = dataDir(map), recs = refsOf(doc).filter((r) => r.internal), seen = new Set(), out = [];
    const view = (rel, rec, f) => ({
      id: internalRefId(rel), internal: true, path: rel, absPath: path.join(dir, ...rel.split('/')), title: rel, kind: 'file',
      role: rec?.role || 'internal', roleLabel: roleName(locale, rec?.role || 'internal'), exists: !!f,
      ...(f ? { size: f.size, mtime: f.mtime } : {}), ...(rec?.description ? { description: rec.description } : {}),
      autoDescription: extLabel(rel, locale), ...(rec?.comments?.length ? { comments: rec.comments } : {}),
    });
    if (fs.existsSync(dir)) for (const f of listFolder(dir, 1000).files) { seen.add(f.file); out.push(view(f.file, recs.find((r) => r.path === f.file), f)); }
    for (const r of recs) if (!seen.has(r.path)) out.push(view(r.path, r, null));
    return out;
  }
  /** Remove a record that is back at its defaults (internal role, no description, no comments). */
  function pruneInternal(doc) {
    if (!Array.isArray(doc.refs)) return;
    doc.refs = doc.refs.filter((r) => !(r.internal && r.role === 'internal' && !r.description && !r.comments?.length));
    if (!doc.refs.length) delete doc.refs;
  }
  /** If key (ID, title, path, or absolute path) refers to an internal file, return its path in the data folder. */
  function internalRel(doc, map, key) {
    const k = String(key || '').trim();
    if (!k || !map) return null;
    if (k.startsWith('file:') && k.length > 5) return k.slice(5);
    const dir = dataDir(map);
    let p;
    try { p = path.isAbsolute(k) ? path.resolve(k) : path.join(dir, k); } catch { return null; }
    if (!isInside(p, dir) || samePath(p, dir)) return null;
    const rel = path.relative(dir, p).replace(/\\/g, '/');
    return fs.existsSync(p) || refsOf(doc).some((r) => r.internal && r.path === rel) ? rel : null;
  }

  // ---------- External references ----------
  function needExternal(doc, key) {
    const k = String(key || '').trim();
    return refsOf(doc).find((x) => !x.internal && (x.id === k || x.title === k || (k && samePath(x.path, resolvePath(k))))) || null;
  }
  /** Find a reference: { r: external reference } or { rel: path of an internal file }. */
  function needRef(doc, key, map) {
    const r = needExternal(doc, key);
    if (r) return { r };
    const rel = internalRel(doc, map, key);
    if (rel) return { rel };
    throw localizedError(t('Reference not found: {value1}. Use list_refs for available references.', { value1: key }));
  }
  const checkRole = (role, internal = false) => {
    if (role === undefined) return;
    if (role === 'internal' && !internal) throw localizedError(t('The internal role is only for files inside maps/<map-name>.data/.'));
    if (!ROLES.includes(role)) throw localizedError(t('role must be readme, skill, source, program{value1}', { value1: internal ? ' / internal' : '' }));
  };
  const refView = (r, locale) => ({ ...refStatus(r), roleLabel: roleName(locale, r.role) });
  const internalView = (doc, map, rel, locale) => internalViews(doc, map, locale).find((v) => v.path === rel) || null;
  const allViews = (doc, map, locale) => [...refsOf(doc).filter((r) => !r.internal).map((r) => refView(r, locale)), ...internalViews(doc, map, locale)];
  /** Form that AI agents read every time (get_state, attached state), with only the needed fields. */
  const brief = (v) => ({ id: v.id, title: v.title, role: v.role, kind: v.kind, path: v.internal ? v.absPath : v.path, exists: v.exists, ...(v.internal ? { internal: true } : {}),
    ...(v.mtime ? { mtime: v.mtime } : {}), ...(v.description || (!v.internal && v.autoDescription) ? { description: v.description || v.autoDescription } : {}),
    ...(v.comments?.length ? { comments: v.comments.length } : {}) });
  /**
   * References always reported to AI agents (all external ones, and internal files with a role or description), and
   * the number of internal files.
   */
  const forAI = (doc, map, locale) => {
    const ins = internalViews(doc, map, locale);
    const shown = [...refsOf(doc).filter((r) => !r.internal).map(refStatus), ...ins.filter((v) => v.role !== 'internal' || v.description)];
    return { refs: shown.map(brief), internalCount: ins.filter((v) => v.exists).length };
  };

  // ---------- Tools ----------
  api.tool({
    name: 'list_refs', expose: true,
    description: t('List references linked to this map and their roles.'),
    params: {},
    run: (doc, _a, ctx) => allViews(doc, ctx?.map, ctx?.locale),
  });
  api.tool({
    name: 'read_ref', expose: true,
    description: t('Read a linked reference file or a file within a linked reference folder.'),
    params: { id: S, file: S, offset: N, limit: N }, required: ['id'],
    run: (doc, a, ctx) => {
      const hit = needRef(doc, a.id, ctx?.map);
      if (hit.rel) {
        const v = internalView(doc, ctx.map, hit.rel, ctx.locale);
        if (!v?.exists) throw localizedError(t('Internal file not found. It may have been renamed or deleted: {value1}', { value1: hit.rel }));
        return { ref: { id: v.id, title: v.title, role: v.role, internal: true }, ...readText(v.absPath, { ...a, locale: ctx.locale }) };
      }
      const r = hit.r;
      const st = statOf(r.path);
      if (!st) throw localizedError(t('Reference file not found. It may have moved or been deleted: {value1}', { value1: r.path }));
      if (st.isDirectory()) {
        if (!a.file) return { ref: refView(r, ctx.locale), ...listFolder(r.path) };
        const f = path.resolve(r.path, a.file);
        if (path.relative(r.path, f).startsWith('..')) throw localizedError(t('The path must be inside the reference folder'));
        return readText(f, { ...a, locale: ctx.locale });
      }
      return { ref: { id: r.id, title: r.title, role: r.role }, ...readText(r.path, { ...a, locale: ctx.locale }) };
    },
  });
  api.tool({
    name: 'add_ref', expose: true, mutates: true,
    description: t('Link an existing file or folder to the map without copying it. Set its role, title, or description as needed.'),
    params: { path: S, role: S, title: S, description: S }, required: ['path'],
    run: (doc, a, ctx) => {
      const p = resolvePath(a.path);
      const st = fs.statSync(p, { throwIfNoEntry: false });
      if (!st) throw localizedError(t('File or folder not found: {value1}', { value1: p }));
      const dir = ctx?.map ? dataDir(ctx.map) : null;
      if (dir && st.isFile() && isInside(p, dir)) { // A file in the data folder becomes an internal file record
        checkRole(a.role, true);
        const rel = path.relative(dir, p).replace(/\\/g, '/');
        const r = internalRef(doc, rel, true);
        if (a.role) r.role = a.role;
        if (a.description !== undefined) { if (a.description) r.description = String(a.description); else delete r.description; }
        pruneInternal(doc);
        return internalView(doc, ctx.map, rel, ctx.locale);
      }
      checkRole(a.role);
      if (!Array.isArray(doc.refs)) doc.refs = [];
      const list = doc.refs;
      let r = list.find((x) => !x.internal && samePath(x.path, p));
      if (!r) { r = { id: ulid(), path: p, kind: st.isDirectory() ? 'folder' : 'file', role: a.role || guessRole(p, st), title: a.title || path.basename(p) || p, addedAt: ctx.ts, addedBy: ctx.actor }; list.push(r); }
      else { if (a.role) r.role = a.role; if (a.title) r.title = a.title; }
      if (a.description !== undefined) { if (a.description) r.description = String(a.description); else delete r.description; }
      return refView(r, ctx.locale);
    },
  });
  api.tool({
    name: 'update_ref', expose: true, mutates: true,
    description: t('Update a linked reference\'s role, title, description, or other supported metadata.'),
    params: { id: S, role: S, title: S, description: S, path: S }, required: ['id'],
    run: (doc, a, ctx) => {
      const hit = needRef(doc, a.id, ctx?.map);
      if (hit.rel) {
        if (a.title !== undefined || a.path) throw localizedError(t('To rename an internal file, use plugin_call { plugin: "files", tool: "rename_file", args: { from, to } }.'));
        checkRole(a.role, true);
        const r = internalRef(doc, hit.rel, true);
        if (a.role) r.role = a.role;
        if (a.description !== undefined) { if (String(a.description).trim()) r.description = String(a.description).trim(); else delete r.description; }
        pruneInternal(doc);
        return internalView(doc, ctx.map, hit.rel, ctx.locale);
      }
      const r = hit.r;
      checkRole(a.role);
      if (a.role) r.role = a.role;
      if (a.title !== undefined) r.title = String(a.title).trim() || path.basename(r.path);
      if (a.description !== undefined) { if (String(a.description).trim()) r.description = String(a.description).trim(); else delete r.description; }
      if (a.path) {
        const p = resolvePath(a.path);
        const st = fs.statSync(p, { throwIfNoEntry: false });
        if (!st) throw localizedError(t('File or folder not found: {value1}', { value1: p }));
        r.path = p; r.kind = st.isDirectory() ? 'folder' : 'file';
      }
      return refView(r, ctx.locale);
    },
  });
  api.tool({
    name: 'move_ref', expose: true, mutates: true, description: t('Reorder a linked reference in the map.'),
    params: { id: S, index: N }, required: ['id', 'index'],
    run: (doc, a, ctx) => {
      const hit = needRef(doc, a.id, ctx?.map);
      if (hit.rel) throw localizedError(t('Internal files are sorted by path'));
      const list = refsOf(doc), r = hit.r;
      list.splice(list.indexOf(r), 1);
      list.splice(Math.max(0, Math.min(list.length, a.index)), 0, r);
      return list.map((x) => x.id);
    },
  });
  api.tool({
    name: 'remove_ref', expose: true, mutates: true, description: t('Remove a reference link. Its file or folder stays in place.'),
    params: { id: S }, required: ['id'],
    run: (doc, a, ctx) => {
      const hit = needRef(doc, a.id, ctx?.map);
      const r = hit.r || internalRef(doc, hit.rel);
      if (!r) return { removed: null, note: t('This internal file has no saved role, description or comments').in(ctx.locale) };
      doc.refs = refsOf(doc).filter((x) => x !== r);
      if (!doc.refs.length) delete doc.refs;
      return { removed: r.title };
    },
  });

  // ---------- map.refs of get_state ----------
  api.stateInfo({ id: 'refs', run: (doc, ctx) => { const x = forAI(doc, ctx?.map, ctx?.locale); return { refs: x.refs, ...(x.internalCount ? { internalFiles: x.internalCount } : {}) }; } });

  // ---------- State attached for AI agents (<mindmap-state>) ----------
  const fmtTime = (iso, locale) => (iso ? new Date(iso).toLocaleString(locale === 'en' ? 'en-US' : 'ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
  api.context({
    id: 'refs',
    run: (doc, ctx) => {
      const { refs, internalCount } = forAI(doc, ctx.map, ctx.locale);
      if (!refs.length && !internalCount) return {};
      const head = [], tail = [];
      const internalLine = internalCount ? t('Internal files in maps/{value1}.data/: {value2}. Use list_refs to list them and read_ref or direct file reading to read them.', { value1: (ctx.map), value2: (internalCount) }).in(ctx.locale) : '';
      // List: just one line if the contents (ID, name, role, path, description, existence) equal what was sent
      // before. A new modification date alone does not send it again.
      const sig = refs.map((r) => [r.id, r.title, r.role, r.path, r.exists, r.description || '']);
      if (!refs.length) head.push(internalLine);
      else if (ctx.once('refs-list', sig)) {
        head.push(t('References linked to this map ({value1}). Access their original locations with list_refs, read_ref, or your own file reader:', { value1: (refs.length) }).in(ctx.locale));
        for (const r of refs.slice(0, 20)) head.push(`  - [${roleName(ctx.locale, r.role)}${r.internal ? t(' · internal').in(ctx.locale) : ''}] ${t('“{value}”', { value: r.title }).in(ctx.locale)} ${r.kind === 'folder' ? t('folder').in(ctx.locale) : t('file').in(ctx.locale)} ${r.path}` + (r.exists ? t(' (modified {value1})', { value1: (fmtTime(r.mtime, ctx.locale)) }).in(ctx.locale) : t(' ⚠ missing').in(ctx.locale)) + (r.description ? ` … ${r.description}` : '') + ` id=${r.id}`);
        if (refs.length > 20) head.push(t('  … and {value1} more (list_refs)', { value1: (refs.length - 20) }).in(ctx.locale));
        head.push(t('  Roles: {value1}. Before modifying a reference file, use backup_file. Claude Code Edit/Write does this automatically.', { value1: t('README: read before work and after updates / Skill: follow for matching work / Source material: map or edit when requested / Program: run with run_program').in(ctx.locale) }).in(ctx.locale));
        if (internalLine) head.push('  ' + internalLine);
      } else {
        const count = ROLES.map((k) => [roleName(ctx.locale, k), refs.filter((r) => r.role === k).length]).filter(([, n]) => n).map(([l, n]) => `${l} ${n}`).join(ctx.locale === 'en' ? ', ' : '・');
        head.push(t('This map has {value1} references ({value2}). The list is unchanged since it was shared in this session. Use list_refs to see it again.', { value1: (refs.length), value2: (count) }).in(ctx.locale) + (internalCount ? t(' Internal files: {value1}.', { value1: (internalCount) }).in(ctx.locale) : ''));
      }
      // README contents: only the first time in a session and after changes. For long files, only how to read them.
      let budget = 16000;
      for (const r of refs) {
        if (r.role !== 'readme' || !r.exists || r.kind !== 'file') continue;
        if (!ctx.once('readme:' + r.path, r.mtime)) continue;
        let text;
        try { text = fs.readFileSync(r.path, 'utf8').replace(/^﻿/, ''); } catch { continue; }
        if (text.includes('\0')) continue;
        if (text.length > Math.min(8000, budget)) tail.push(t('--- Read the long README “{value1}” with read_ref (id={value2}) or directly at {value3}.', { value1: (r.title), value2: (r.id), value3: (r.path) }).in(ctx.locale));
        else { tail.push(t('--- Contents of README “{value1}” ({value2}):\n{value3}\n--- End', { value1: (r.title), value2: (r.path), value3: (text.trim()) }).in(ctx.locale)); budget -= text.length; }
      }
      if (tail.length) tail.unshift(t('README references are attached when new to this session or updated. Follow them when working with this map:').in(ctx.locale));
      return { head, tail };
    },
  });
}

// Files view (server part): lists the files related to the map, including those in subfolders, in one list.
// - Collects references and internal files (list_refs of the references plugin), links on nodes, and nodes that use
// internal files (list_files of the map files plugin)
// - Files at the same location become one row with their linked nodes and reference role. Links without a target are
// marked missing
// - Folders are read in parallel by scanFolder (server/core/refs.js), and the results are remembered (refresh reads
// again).
// Reading many files takes a few seconds, so the screen first receives the previous list (quick). It is also kept in
// state/explorer.json so that it survives a restart
import fs from 'node:fs';
import path from 'node:path';
import { textFor } from '../../shared/t.js';

const { t } = textFor(import.meta.url);

const SAVE_MAX = 30; // Number of folders to keep (most recently read)

export default function (api) {
  const { walk, isLocalLink } = api.model;
  const { resolvePath, scanFolder, isInside, statOf } = api.files;
  const keyOf = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
  const SAVE_FILE = path.join(api.root, 'state', 'explorer.json');
  const scans = new Map(); // Folder → list that was read (or its promise while reading)
  let saved = null; // Folder → { at, text: JSON of the finished list }. Same contents as state/explorer.json

  function savedScans() {
    if (!saved) { try { saved = new Map(JSON.parse(fs.readFileSync(SAVE_FILE, 'utf8'))); } catch { saved = new Map(); } }
    return saved;
  }
  function scan(dir, refresh) {
    const k = keyOf(dir);
    if (refresh || !scans.has(k)) scans.set(k, scanFolder(dir).then((r) => { r.files.sort((a, b) => (a.file < b.file ? -1 : 1)); keep(k, r); return r; }));
    return scans.get(k);
  }
  /** Keep a finished list (written only when it changed) */
  function keep(k, r) {
    const all = savedScans(), text = JSON.stringify(r);
    if (all.get(k)?.text === text) return;
    all.set(k, { at: Date.now(), text });
    for (const [x] of [...all].sort((a, b) => b[1].at - a[1].at).slice(SAVE_MAX)) all.delete(x);
    try { fs.writeFileSync(SAVE_FILE + '.tmp', JSON.stringify([...all])); fs.renameSync(SAVE_FILE + '.tmp', SAVE_FILE); } catch { /* The list works even if it cannot be kept */ }
  }
  /** The previous list (does not wait while reading again). null if none */
  const lastScan = (dir) => { const x = savedScans().get(keyOf(dir)); return x ? JSON.parse(x.text) : null; };
  /** Places linked directly to the map: place → { path, nodes, ref } */
  function collect(doc, map, actor, locale) {
    const out = new Map();
    const at = (p) => { const k = keyOf(p); if (!out.has(k)) out.set(k, { path: p, nodes: [] }); return out.get(k); };
    const refs = api.core.call('list_refs', { map }, actor, locale);
    for (const r of refs) at(r.internal ? r.absPath : r.path).ref = r;
    let used = { dir: '', files: [] };
    try { used = api.core.call('plugin_call', { map, plugin: 'files', tool: 'list_files' }, actor, locale); } catch { /* The map files plugin is off */ }
    for (const f of used.files) if (f.users.length) at(path.join(used.dir, f.path)).nodes.push(...f.users.map((u) => u.id));
    walk(doc.root, (n) => { if (n.link && isLocalLink(n.link)) { try { at(resolvePath(n.link)).nodes.push(n.id); } catch { /* Unreadable path */ } } });
    return out;
  }

  api.tool({
    name: 'scan_files',
    description: t('List the files related to the map (references, node links, internal files, and everything in linked folders and their subfolders) with their linked nodes. query=words in the name or path (separated by spaces, all must match), missing:true=only files that were not found, limit=number of files (default 100, 0 for all), refresh:true=read again, quick:true=return the previous list at once (for the screen; may be outdated and then has cached:true). Returns { total, roots: [{ path, title, refId, nodes, folders (folders linked to nodes), files: [{ file (path from path), size, mtime, nodes, refId, role, missing }] }] }'),
    params: { query: { type: 'string' }, missing: { type: 'boolean' }, limit: { type: 'number' }, refresh: { type: 'boolean' }, quick: { type: 'boolean' } },
    run: async (doc, a, ctx) => {
      const places = [...collect(doc, ctx.map, ctx.actor, ctx.locale).values()].map((x) => ({ ...x, st: statOf(x.path) }));
      const info = (x) => ({ ...(x.nodes.length ? { nodes: x.nodes } : {}), ...(x.ref ? { refId: x.ref.id, role: x.ref.roleLabel, ...(x.ref.internal ? { internal: true } : {}) } : {}) });
      // Folders to read: folders of references and links that are not inside another of them
      const roots = [];
      for (const x of places.filter((p) => p.st?.isDirectory()).sort((p, q) => p.path.length - q.path.length)) {
        const parent = roots.find((r) => isInside(x.path, r.path));
        if (parent) parent.folders[path.relative(parent.path, x.path).replace(/\\/g, '/')] = info(x);
        else roots.push({ path: x.path, title: x.ref?.title || path.basename(x.path) || x.path, ...info(x), folders: {}, files: [] });
      }
      const rest = new Map(places.filter((p) => !p.st?.isDirectory()).map((x) => [keyOf(x.path), x]));
      const last = a.quick ? roots.map((r) => lastScan(r.path)) : [], cached = last.some(Boolean);
      const read = await Promise.all(roots.map((r, i) => last[i] || scan(r.path, a.refresh)));
      for (const [i, r] of roots.entries()) {
        const s = read[i];
        if (s.truncated) r.truncated = true;
        r.files = s.files.map((f) => {
          const k = keyOf(path.join(r.path, f.file)), x = rest.get(k);
          rest.delete(k);
          return x ? { ...f, ...info(x) } : f;
        });
      }
      // The rest: files outside the folders read, and files that were not found. Grouped by folder
      for (const x of rest.values()) {
        const dir = x.ref?.internal ? x.path.slice(0, -x.ref.path.length - 1) : path.dirname(x.path); // Internal files are grouped by data folder
        let r = roots.find((y) => isInside(x.path, y.path));
        if (!r) roots.push(r = { path: dir, title: x.ref?.internal ? t('Internal files').in(ctx.locale) : path.basename(dir) || dir, partial: true, folders: {}, files: [] });
        r.files.push({ file: path.relative(r.path, x.path).replace(/\\/g, '/'), ...(x.st ? { size: x.st.size, mtime: x.st.mtime.toISOString() } : { missing: true }), ...info(x) });
      }
      const words = String(a.query || '').toLowerCase().split(/\s+/).filter(Boolean);
      let total = 0, left = a.limit === 0 ? Infinity : a.limit || 100;
      for (const r of roots) {
        const hit = r.files.filter((f) => (!a.missing || f.missing) && words.every((w) => `${r.title}/${f.file}`.toLowerCase().includes(w)));
        total += hit.length;
        r.files = hit.slice(0, left);
        left -= r.files.length;
      }
      return { total, ...(cached ? { cached } : {}), roots: words.length || a.missing ? roots.filter((r) => r.files.length) : roots };
    },
  });
}

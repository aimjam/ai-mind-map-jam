// Memory layers (server part): archive (surface → deep layer), return to the surface (deep layer → surface), and search
// and read the deep layer
// Location of the deep layer: maps/<map name>.data/deep/deep.json (current) and old-<date>-<number>.json (older records
// split off). Recorded in Git
// { format: "aimm-deep/1", map, entries: [ record ] }
// record = { id: node ID of the root of the archived branch, at, by, parentId, parentPath: [{id,text}] (from the root
// to the parent), index,
// node: the branch itself (with descendants, system records, and comments), relations: [links], groups: [{id,name}],
// prev: [{at, node}] (versions archived earlier) }
// A branch is in the deep layer if the root of its record is not in the current map. If undo (Ctrl+Z) brings it back to
// the map, the record remains but no longer counts as deep
// → Undoing either archiving or returning never conflicts with the records (returning does not delete the record
// either)
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { canonicalAttrs } from '../../shared/system-i18n.js';
import { localizedError, textFor } from '../../shared/t.js';

const { t, tn } = textFor(import.meta.url);

// Load the shared part (logic.js) with its modification time so that it is read again after a change
const logicFile = fileURLToPath(new URL('./logic.js', import.meta.url));
const L = await import(pathToFileURL(logicFile).href + '?v=' + fs.statSync(logicFile).mtimeMs);
const retrievalFile = fileURLToPath(new URL('./retrieval.js', import.meta.url));
const { registerRetrieval, registerBrowser } = await import(pathToFileURL(retrievalFile).href + '?v=' + fs.statSync(retrievalFile).mtimeMs);

const organizeFile = fileURLToPath(new URL('./organize.js', import.meta.url));
const { registerOrganization } = await import(pathToFileURL(organizeFile).href + '?v=' + fs.statSync(organizeFile).mtimeMs);

export default function (api) {
  const { walk, findNode, oneLine, normalizeNode, nowISO } = api.model;
  const S = { type: 'string' }, B = { type: 'boolean' }, N = { type: 'number' }, A = { type: 'array', items: { type: 'string' } };
  const FORMAT = 'aimm-deep/1';
  const mapsDir = path.join(api.root, 'maps');
  const deepDir = (map) => path.join(mapsDir, map + '.data', 'deep');
  const CUR = 'deep.json';
  const confOf = (doc) => L.conf(doc.plugins?.memory?.settings, (() => { let keys; return (key) => (keys ??= api.model.attrKeys(doc)).has(key); })());

  // ---------- Files of the deep layer ----------
  const cache = new Map(); // File → { mtime, data }
  function readFile(file) {
    let st;
    try { st = fs.statSync(file); } catch { return null; }
    const c = cache.get(file);
    if (c && c.mtime === st.mtimeMs) return c.data;
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(data.entries)) data.entries = [];
    cache.set(file, { mtime: st.mtimeMs, data });
    return data;
  }
  function writeFile(map, name, data) {
    const dir = deepDir(map), file = path.join(dir, name);
    fs.mkdirSync(dir, { recursive: true });
    if (!data.entries.length && name !== CUR) { try { fs.unlinkSync(file); } catch { /* Does not exist */ } cache.delete(file); return; }
    fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n', 'utf8');
    cache.delete(file);
  }
  /** All deep files of the map [{ name, data }] (the current one first) */
  function files(map) {
    const dir = deepDir(map);
    let names = [];
    try { names = fs.readdirSync(dir).filter((f) => f === CUR || /^old-.*\.json$/.test(f)); } catch { return []; }
    names.sort((a, b) => (a === CUR ? -1 : b === CUR ? 1 : b.localeCompare(a)));
    return names.map((name) => { try { return { name, data: readFile(path.join(dir, name)) }; } catch (err) { return { name, error: err.message, data: { entries: [] } }; } }).filter((f) => f.data);
  }
  /** How versions are compared: temporary states of the root (candidate, archive) are ignored */
  const same = (n) => { const c = JSON.parse(JSON.stringify(n)); if (L.TRANSIENT.includes(L.memOf(c))) delete c.meta.attrs[L.TAG]; return JSON.stringify(c); };
  const blank = (map) => ({ format: FORMAT, map, entries: [] });

  /** When the current file becomes large, split off the records archived earliest into another file */
  function splitIfBig(map, cur, c) {
    let count = 0, size = 0;
    const weights = cur.entries.map((e) => {
      const nodes = L.countNodes(e.node), bytes = Buffer.byteLength(JSON.stringify(e, null, 2));
      size += bytes;
      count += nodes;
      return { e, nodes, bytes };
    });
    if (count <= c.splitNodes && Buffer.byteLength(JSON.stringify(cur, null, 2)) <= c.splitBytes) return null;
    weights.sort((a, b) => String(a.e.at).localeCompare(String(b.e.at)));
    const moved = [];
    for (const w of weights) {
      if (moved.length + 1 >= weights.length || (count <= c.splitNodes * 0.7 && size <= c.splitBytes * 0.7)) break;
      moved.push(w.e);
      size -= w.bytes;
      count -= w.nodes;
    }
    if (!moved.length) return null;
    const movedSet = new Set(moved);
    cur.entries = cur.entries.filter((e) => !movedSet.has(e));
    const day = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    let n = 1, name;
    do { name = `old-${day}-${String(n++).padStart(3, '0')}.json`; } while (fs.existsSync(path.join(deepDir(map), name)));
    writeFile(map, name, { format: FORMAT, map, entries: moved });
    return name;
  }

  // ---------- Contents of the deep layer ----------
  const liveIds = (doc) => { const s = new Set(); walk(doc.root, (n) => { s.add(n.id); }); return s; };
  /** IDs of the nodes now in other maps (to decide what is deep; read again only when the file changes) */
  const otherLive = new Map();
  function liveOf(map, doc, mapName) {
    if (map === mapName) return liveIds(doc);
    const file = path.join(mapsDir, map + '.json');
    let st;
    try { st = fs.statSync(file); } catch { return new Set(); }
    const c = otherLive.get(file);
    if (c && c.mtime === st.mtimeMs) return c.ids;
    let ids = new Set();
    try { ids = liveIds(JSON.parse(fs.readFileSync(file, 'utf8'))); } catch { /* Unreadable */ }
    otherLive.set(file, { mtime: st.mtimeMs, ids });
    return ids;
  }
  /** Records in the deep layer [{ map, file, entry }] */
  function activeEntries(map, live) {
    const out = [];
    for (const f of files(map)) for (const e of f.data.entries) if (e?.node && !live.has(e.id)) out.push({ map, file: f.name, entry: e });
    return out;
  }
  // Reuse the ID index of unchanged files. Branches returned to the surface are excluded each time.
  const indexes = new WeakMap();
  function entriesFor(doc, map, ids) {
    const live = liveIds(doc), wanted = new Set(ids.filter((id) => !live.has(id))), out = [];
    for (const { data } of files(map)) {
      if (!wanted.size) break;
      let index = indexes.get(data);
      if (!index) {
        index = new Map(data.entries.filter((e) => e?.node).map((e) => [e.id, e]));
        indexes.set(data, index);
      }
      const accept = (id) => {
        if (wanted.has(id) && index.has(id)) { out.push(index.get(id)); wanted.delete(id); }
      };
      if (wanted.size < index.size) wanted.forEach(accept);
      else index.forEach((_e, id) => accept(id));
    }
    return out;
  }
  registerRetrieval(api, L, entriesFor);
  registerBrowser(api, L, { files, liveOf, deepMaps });
  function deepMaps() {
    try { return fs.readdirSync(mapsDir).filter((d) => d.endsWith('.data') && fs.existsSync(path.join(mapsDir, d, 'deep'))).map((d) => d.slice(0, -5)); } catch { return []; }
  }
  /** Find a node in a record → { node, path: [ancestors…] } */
  function findIn(root, id) {
    let hit = null;
    (function rec(n, p) { if (hit) return; if (n.id === id) { hit = { node: n, path: p }; return; } for (const c of n.children || []) rec(c, [...p, n]); })(root, []);
    return hit;
  }
  /**
   * Tags in search results { tags: { name: value (true if none; first line of long text, up to 40 characters) } }
   * (without the IDs of originals; adds nothing if there are none)
   */
  const tagsOf = (n) => {
    const tags = {};
    for (const [k, v] of Object.entries(n.meta?.attrs || {})) { if (k !== L.SRC) tags[k] = v === true || typeof v === 'number' ? v : oneLine(String(v).split('\n')[0], 40); }
    return Object.keys(tags).length ? { tags } : {};
  };
  const dateOf = (n) => n.meta?.system?.updatedAt || n.meta?.system?.createdAt || '';
  const pathStr = (entry, inner) => [...(entry.parentPath || []).map((p) => oneLine(p.text, 20)), ...inner.map((p) => oneLine(p.text, 20))].join(' > ');
  /** Find a record by the ID of any node in it */
  function entryOf(map, live, id) {
    const entries = activeEntries(map, live);
    const root = entries.find((a) => a.entry.id === id);
    if (root) return { ...root, hit: { node: root.entry.node, path: [] } };
    for (const a of entries) { const f = findIn(a.entry.node, id); if (f) return { ...a, hit: f }; }
    return null;
  }

  // ---------- Status ----------
  function status(doc, map) {
    const c = confOf(doc), s = L.summary(doc, c), act = activeEntries(map, liveIds(doc));
    const brief = (n) => ({ id: n.id, text: oneLine(n.text, 40) });
    return {
      surfaceNodes: s.surface,
      deep: { branches: act.length, nodes: act.reduce((sum, a) => sum + L.countNodes(a.entry.node), 0), files: files(map).length },
      sinkQueue: s.sink.map(brief), candidates: s.cand.map(brief), doneBranches: s.done.map(brief), tempExpired: s.temp.map(brief), knowledge: s.know.length,
      settings: c,
    };
  }

  api.tool({
    name: 'memory_status', expose: true,
    description: t('Status of the memory layers: number of surface nodes, deep layer (branches and nodes), branches marked to archive (sinkQueue), candidates, finished branches, temporary nodes no longer needed, number of knowledge nodes, and settings'),
    params: {},
    run: (doc, _a, ctx) => status(doc, ctx.map),
  });

  /**
   * Tag definitions (if missing): state = choice, originals = memory type 🗄 (its chip on the node becomes a button
   * that opens the originals).
   * Created only the first time. The user can change the type, icon, and display rules later
   */
  function ensureDefs(doc, src) {
    doc.schema = doc.schema || {}; doc.schema.attrs = doc.schema.attrs || {};
    if (!doc.schema.attrs[L.TAG]) doc.schema.attrs[L.TAG] = { type: 'select', options: L.VALUES.map((v) => v.value) };
    if (src && !doc.schema.attrs[L.SRC]) doc.schema.attrs[L.SRC] = { type: 'memory', icon: '🗄' };
  }

  // Keep direct links to the source IDs when knowledge is combined again.
  const inherit = (nodes) => [...new Set(nodes.flatMap((node) => {
    const ids = L.sourcesOf(node);
    return ids.length ? ids : [node.id];
  }))];
  // ---------- Archive ----------
  const sinkTool = {
    name: 'memory_sink', mutates: true, expose: true,
    description: t('Archive branches in the deep layer (remove them from the map and store them in maps/<map name>.data/deep/; can be undone). Without ids, archives all branches with the tag 記憶 = 深層へ. knowledge: [{ from: [IDs of archived branches…], text, note?, attrs?, parentId?, index? }] creates knowledge nodes (記憶/原本 = IDs of the originals; does not set 記憶 = 定着) at the place of from[0] (change it with parentId)'),
    params: { ids: A, knowledge: { type: 'array', items: { type: 'object' } } },
    run: (doc, a, ctx, successors = []) => {
      const c = confOf(doc);
      const want = a.ids?.length ? a.ids : L.sinkTargets(doc).map((n) => n.id);
      if (!want.length) throw localizedError(t('There are no branches to archive (set the tag Memory = archive or specify ids)'));
      const requested = new Set(want), positions = new Map();
      (function visit(node, parent, index, path) {
        if (requested.has(node.id)) positions.set(node.id, { node, parent, index, path });
        const ancestors = [...path, node];
        node.children.forEach((child, i) => visit(child, node, i, ancestors));
      })(doc.root, null, 0, []);
      const found = [...requested].map((id) => { const f = positions.get(id); if (!f) throw localizedError(t('Node not found: {id}', { id })); if (!f.parent) throw localizedError(t('The root node cannot be archived')); return f; });
      // Leave out nodes whose ancestor is also archived (they move with the branch)
      const tops = found.filter((f) => !f.path.some((p) => requested.has(p.id)));
      const sinkIds = new Set(tops.map((f) => f.node.id));
      const byId = new Map(tops.map((f) => [f.node.id, f.node]));
      // Check the knowledge nodes first
      const know = (a.knowledge || []).map((k) => {
        const from = [].concat(k.from || []).map(String).filter(Boolean);
        if (!from.length) throw localizedError(t('knowledge needs from (IDs of the original branches to combine)'));
        for (const id of from) if (!sinkIds.has(id)) throw localizedError(t('from in knowledge must be IDs of branches archived now: {id}', { id }));
        if (!String(k.text || '').trim()) throw localizedError(t('knowledge needs text (the text of the knowledge node)'));
        if (k.parentId && (!findNode(doc, k.parentId) || [...sinkIds].some((s) => findIn(findNode(doc, s).node, k.parentId)))) throw localizedError(t('parentId in knowledge is not a node that stays on the surface: {id}', { id: k.parentId }));
        const refs = inherit(from.map((id) => byId.get(id)));
        const inside = new Set(refs);
        for (const id of from) walk(byId.get(id), (n) => {
          if (n.id !== id && inside.has(n.id)) throw localizedError(t('The branch contains originals that are on the surface. Archive those originals on their own first'));
        });
        return { ...k, from, refs };
      });

      // Create the records (written to the deep file before the map changes; if that fails, the map stays as it is)
      const ts = ctx.ts || nowISO();
      const all = files(ctx.map).map((f) => {
        if (f.error) throw localizedError(t('Could not read the deep layer: {file}', { file: f.name }));
        return { ...f, data: { ...f.data, entries: f.data.entries.slice() } };
      });
      const cur = all.find((f) => f.name === CUR)?.data || blank(ctx.map);
      const touched = new Map([[CUR, cur]]);
      const owners = new Map();
      walk(doc.root, (n) => {
        for (const id of L.sourcesOf(n)) if (sinkIds.has(id)) {
          if (!owners.has(id)) owners.set(id, new Set());
          owners.get(id).add(n.id);
        }
      });
      const previous = new Map();
      for (const fl of all) {
        const keep = [];
        for (const e of fl.data.entries) {
          if (!sinkIds.has(e.id)) { keep.push(e); continue; }
          if (!previous.has(e.id)) previous.set(e.id, []);
          previous.get(e.id).push(e);
          touched.set(fl.name, fl.data);
        }
        fl.data.entries = keep;
      }
      const entries = tops.map((f) => {
        const inBranch = new Set(); walk(f.node, (n) => { inBranch.add(n.id); });
        const prev = [], knowIds = owners.get(f.node.id) || new Set();
        // Do not count the earlier knowledge as a new original; let the tidying history lead to where it was combined
        // or split.
        for (const id of successors) knowIds.add(id);
        for (const old of previous.get(f.node.id) || []) {
          for (const k of old.knowledgeIds || []) knowIds.add(k);
          prev.push(...(old.prev || []));
          if (same(old.node) !== same(f.node)) prev.push({ at: old.at, node: old.node });
        }
        return {
          id: f.node.id, at: ts, by: ctx.actor || 'user',
          parentId: f.parent.id, parentPath: f.path.map((p) => ({ id: p.id, text: oneLine(p.text, 60) })), index: f.index,
          node: JSON.parse(JSON.stringify(f.node)),
          relations: (doc.relations || []).filter((r) => inBranch.has(r.from) || inBranch.has(r.to)).map((r) => ({ ...r })),
          groups: (doc.groups || []).filter((g) => (g.nodeIds || []).some((i) => inBranch.has(i))).map((g) => ({ id: g.id, name: g.name, nodeIds: g.nodeIds.filter((i) => inBranch.has(i)) })),
          knowledgeIds: [...knowIds].filter((k) => findNode(doc, k)), // Knowledge nodes from earlier archiving (those that still exist)
          ...(prev.length ? { prev } : {}),
        };
      });

      // Create the knowledge nodes (just before the originals, so they remain in that place after archiving)
      const made = [];
      for (const k of know) {
        const node = { id: undefined, text: String(k.text), children: [], style: {}, meta: {}, attrs: { ...canonicalAttrs(doc, k.attrs || {}), [L.SRC]: k.refs.join(' ') } }; // The state “knowledge” is not set (the user decides)
        if (k.note) node.note = String(k.note);
        normalizeNode(node, ctx.actor || 'user', ts, new Set());
        let parent, index;
        if (k.parentId) { parent = findNode(doc, k.parentId).node; index = k.index ?? parent.children.length; }
        else { const f = findNode(doc, k.from[0]); parent = f.parent; index = f.index; }
        parent.children.splice(Math.max(0, Math.min(parent.children.length, index)), 0, node);
        made.push(node.id);
        const merged = new Set(k.from);
        for (const e of entries) if (merged.has(e.id)) e.knowledgeIds.push(node.id);
      }

      cur.entries.push(...entries);
      const split = splitIfBig(ctx.map, cur, c);
      for (const [name, data] of touched) writeFile(ctx.map, name, data);

      // Remove from the map (with links and group membership; same cleanup as deleting)
      let removed = 0;
      const parents = new Set();
      for (const f of tops) { removed += L.countNodes(f.node); parents.add(f.parent); }
      for (const parent of parents) parent.children = parent.children.filter((n) => !sinkIds.has(n.id));
      const alive = liveIds(doc);
      for (const g of doc.groups || []) g.nodeIds = (g.nodeIds || []).filter((i) => alive.has(i));
      doc.relations = (doc.relations || []).filter((r) => alive.has(r.from) && alive.has(r.to));
      // Tag definitions (if missing): state = choice, originals = memory type (its chip on the node becomes a button
      // that opens the originals).
      // Created only the first time. The user can change the type and display rules later
      ensureDefs(doc, made.length > 0);
      return {
        sunk: tops.map((f) => ({ id: f.node.id, text: oneLine(f.node.text, 40) })), nodes: removed, knowledge: made,
        deepFile: `maps/${ctx.map}.data/deep/${CUR}`, ...(split ? { splitTo: split } : {}),
      };
    },
  };
  api.tool(sinkTool);
  registerOrganization(api, L, sinkTool.run, ensureDefs, entriesFor);

  // ---------- Combine (originals stay on the surface) ----------
  api.tool({
    name: 'memory_gather', mutates: true, expose: true,
    description: t('Combine surface or deep nodes into a knowledge node (記憶/原本 = IDs of the combined nodes, or of their branch for deep nodes. The originals stay as they are; sink:true archives surface originals. Does not set 記憶 = 定着. Can be undone). into = ID of an existing surface node: adds to that node instead of creating one (links the originals, and replaces text and note if given). ids = IDs of the nodes to combine, text = text of the knowledge node, note and attrs are optional. It is placed right after ids[0] (under the same parent; change it with parentId and index). To archive the originals, use knowledge in memory_sink'),
    params: { ids: A, into: S, text: S, note: S, attrs: { type: 'object' }, parentId: S, index: { type: 'number' }, sink: B }, required: ['ids'],
    run: (doc, a, ctx) => {
      const ids = [...new Set([].concat(a.ids || []).map(String).filter(Boolean))];
      if (!ids.length) throw localizedError(t('ids (IDs of the nodes to combine) is required'));
      const live = liveIds(doc), found = [], deep = [];
      for (const id of ids) {
        const f = findNode(doc, id);
        if (f) { if (!f.parent) throw localizedError(t('The root node cannot be combined')); found.push(f); continue; }
        const hit = entryOf(ctx.map, live, id);
        if (!hit) throw localizedError(t('Node not found: {id}', { id }));
        deep.push({ id, entry: hit.entry });
      }
      // Originals of deep nodes are linked by the ID of the archived branch (originals are read and returned by branch)
      const all = [...inherit(found.map((f) => f.node)), ...deep.flatMap((d) => (d.id === d.entry.id ? inherit([d.entry.node]) : [d.entry.id]))];
      // Surface branches to archive (without those whose ancestor is also chosen, as they move with the branch). Before
      // changing anything, check that no node to keep is inside
      const tops = a.sink ? found.filter((f) => !f.path.some((p) => ids.includes(p.id))) : [];
      const inTops = (id) => tops.some((f) => findIn(f.node, id));
      const target = a.into ? findNode(doc, a.into) : null;
      if (a.into) {
        if (!target) throw localizedError(t('into must be the ID of a surface node: {id}', { id: a.into }));
        if (!target.parent) throw localizedError(t('Nothing can be added to the root node'));
        if (ids.includes(target.node.id)) throw localizedError(t('The node to add to must not be one of the source nodes'));
        if (inTops(target.node.id)) throw localizedError(t('The node to add to is inside a branch that will be archived. Keep the originals on the surface or choose another node'));
      } else if (!String(a.text || '').trim()) throw localizedError(t('text (the text of the knowledge node) is required'));
      const refs = [...new Set([...(target ? L.sourcesOf(target.node) : []), ...all])].filter((id) => id !== target?.node.id);
      let parent, index;
      if (!target) {
        if (a.parentId) { const p = findNode(doc, a.parentId); if (!p) throw localizedError(t('Node for parentId not found: {id}', { id: a.parentId })); parent = p.node; index = a.index ?? parent.children.length; }
        else if (tops.length || found.length) { const f = tops[0] || found[0]; parent = f.parent; index = f.index + 1; }
        else { // All sources are deep: near the place they had before archiving
          const e = deep[0].entry, near = [e.parentId, ...[...(e.parentPath || [])].reverse().map((p) => p.id)].find((id) => live.has(id));
          parent = near ? findNode(doc, near).node : doc.root; index = parent.children.length;
        }
        if (inTops(parent.id)) throw localizedError(t('The destination is inside a branch that will be archived. Keep the originals on the surface or choose another place'));
      }
      if (tops.length) {
        const linked = new Set(refs);
        walk(doc.root, (n) => { for (const id of L.sourcesOf(n)) linked.add(id); });
        for (const f of tops) walk(f.node, (n) => { if (n.id !== f.node.id && linked.has(n.id)) throw localizedError(t('A branch to archive contains originals that are on the surface. Archive those originals on their own first, or keep them on the surface')); });
      }
      let node;
      if (target) {
        node = target.node;
        if (String(a.text || '').trim()) node.text = String(a.text).trim();
        if (a.note !== undefined) node.note = String(a.note);
        node.meta.attrs = { ...node.meta.attrs, ...canonicalAttrs(doc, a.attrs || {}), [L.SRC]: refs.join(' ') };
        api.model.touch(node, ctx.actor || 'user', 'knowledge-mix', ctx.ts || nowISO());
      } else {
        node = { id: undefined, text: String(a.text), children: [], style: {}, meta: {}, attrs: { ...canonicalAttrs(doc, a.attrs || {}), [L.SRC]: refs.join(' ') } };
        if (a.note) node.note = String(a.note);
        normalizeNode(node, ctx.actor || 'user', ctx.ts || nowISO(), new Set());
        parent.children.splice(Math.max(0, Math.min(parent.children.length, index)), 0, node);
      }
      ensureDefs(doc, true);
      const sunk = tops.length ? sinkTool.run(doc, { ids: tops.map((f) => f.node.id) }, ctx, [node.id]).sunk.length : 0;
      const at = target ? target.parent : parent;
      return { id: node.id, ...(target ? { into: true } : { created: 1 }), from: ids, ...(sunk ? { sunk } : {}), originals: refs, parent: { id: at.id, text: oneLine(at.text, 40) } };
    },
  });

  // ---------- Return to the surface ----------
  api.tool({
    name: 'memory_surface', mutates: true, expose: true,
    description: t('Return a deep branch to the surface (id = ID of any node in the branch; the whole branch returns; can be undone). Destination: parentId if given → below the knowledge node made from it → its former parent → the nearest remaining ancestor → the root'),
    params: { id: S, parentId: S }, required: ['id'],
    run: (doc, a, ctx) => {
      const live = liveIds(doc), hit = entryOf(ctx.map, live, a.id);
      if (!hit) throw localizedError(t('The deep layer has no such node: {id}', { id: a.id }));
      const e = hit.entry, node = JSON.parse(JSON.stringify(e.node));
      walk(node, (n) => { if (live.has(n.id)) throw localizedError(t('Part of this branch is already on the surface ({text}). Move or delete that node first', { text: oneLine(n.text, 30) })); });
      let parent = null, index, how;
      if (a.parentId) { parent = findNode(doc, a.parentId)?.node; if (!parent) throw localizedError(t('Node for parentId not found: {id}', { id: a.parentId })); how = t('in the chosen place'); if (a.parentId === e.parentId) index = e.index; }
      if (!parent) {
        walk(doc.root, (n) => { if (!parent && L.sourcesOf(n).includes(e.id)) parent = n; });
        if (parent) how = t('below the knowledge node');
      }
      if (!parent && live.has(e.parentId)) { parent = findNode(doc, e.parentId).node; index = e.index; how = t('below its former parent'); }
      if (!parent) for (const p of [...(e.parentPath || [])].reverse()) { if (live.has(p.id)) { parent = findNode(doc, p.id).node; how = t('below the nearest remaining ancestor'); break; } }
      if (!parent) { parent = doc.root; how = t('below the root'); }
      // Remove temporary states (candidate, archive)
      if (L.TRANSIENT.includes(L.memOf(node))) delete node.meta.attrs[L.TAG];

      const i = index === undefined ? parent.children.length : Math.max(0, Math.min(parent.children.length, index));
      parent.children.splice(i, 0, node);
      // Restore links and group membership (only where the other side still exists)
      const now = liveIds(doc), have = new Set((doc.relations || []).map((r) => r.id));
      doc.relations = doc.relations || [];
      for (const r of e.relations || []) if (now.has(r.from) && now.has(r.to) && !have.has(r.id)) doc.relations.push({ ...r });
      for (const g of e.groups || []) { const dg = (doc.groups || []).find((x) => x.id === g.id); if (dg) dg.nodeIds = [...new Set([...(dg.nodeIds || []), ...g.nodeIds.filter((i2) => now.has(i2))])]; }
      return { surfaced: { id: node.id, text: oneLine(node.text, 40), nodes: L.countNodes(node) }, parentId: parent.id, where: how.in(ctx.locale), sunkAt: e.at };
    },
  });

  // ---------- Tidying history ----------
  api.tool({
    name: 'memory_history', expose: true,
    description: t('Tidying history (archived branches, newest first): when, by whom, which branch (number of nodes, place at the time), and which knowledge node it was combined into. state = deep (in the deep layer) / surface (returned to the surface). limit defaults to 50'),
    params: { limit: N },
    run: (doc, a, ctx) => {
      const live = new Map(), know = new Map(); // ID of an original → IDs of knowledge nodes
      walk(doc.root, (n) => {
        live.set(n.id, n);
        for (const id of L.sourcesOf(n)) { if (!know.has(id)) know.set(id, []); know.get(id).push(n.id); }
      });
      const all = [];
      for (const fl of files(ctx.map)) for (const e of fl.data.entries) if (e?.node) all.push(e);
      all.sort((p, q) => String(q.at).localeCompare(String(p.at)));
      const limit = Math.max(1, Math.min(500, Number(a.limit) || 50));
      return {
        total: all.length,
        items: all.slice(0, limit).map((e) => ({
          id: e.id, text: oneLine(e.node.text, 80), at: e.at, by: e.by, nodes: L.countNodes(e.node), path: (e.parentPath || []).map((p) => oneLine(p.text, 20)).join(' > '),
          state: live.has(e.id) ? 'surface' : 'deep',
          knowledge: [...new Set([...(know.get(e.id) || []), ...(e.knowledgeIds || [])])]
            .filter((id) => live.has(id)).map((id) => ({ id, text: oneLine(live.get(id).text, 60) })),
          ...(e.prev?.length ? { versions: e.prev.length } : {}),
        })),
      };
    },
  });

  // ---------- Search and read ----------
  api.tool({
    name: 'deep_search', expose: true,
    description: t('Search the deep layer (archived originals). branches = search only these branches (IDs of originals, from 記憶/原本 of a knowledge node). query = words (separated by spaces, all must match; text, note, link, tags). Without it, lists the most recently archived. all:true searches all maps; since / until (YYYY-MM-DD) limit the dates nodes were created or updated. limit defaults to 30'),
    params: { query: S, all: B, since: S, until: S, limit: N, branches: A },
    run: (doc, a, ctx) => {
      const maps = a.all ? [...new Set([ctx.map, ...deepMaps()])] : [ctx.map];
      const m = L.matcher(a.query), since = a.since || '', until = a.until ? a.until + '￿' : '';
      const limit = Math.max(1, Math.min(200, Number(a.limit) || 30)), hits = [];
      let entries = 0;
      const only = a.branches?.length ? new Set(a.branches.map(String)) : null;
      for (const map of maps) {
        for (const x of activeEntries(map, liveOf(map, doc, ctx.map))) {
          if (only && !only.has(x.entry.id)) continue;
          entries++;
          (function rec(n, inner) {
            const d = dateOf(n), cd = n.meta?.system?.createdAt || '';
            const inRange = (!since || d >= since || cd >= since) && (!until || cd <= until || d <= until);
            if (inRange && (m ? m(n) : n === x.entry.node)) hits.push({ map, id: n.id, text: oneLine(n.text, 80), path: pathStr(x.entry, inner), branch: x.entry.id, sunkAt: x.entry.at, updatedAt: d, ...(n.children?.length ? { children: n.children.length } : {}), ...tagsOf(n) });
            if (m) for (const k of n.children || []) rec(k, [...inner, n]);
          })(x.entry.node, []);
        }
      }
      hits.sort((p, q) => String(q.sunkAt).localeCompare(String(p.sunkAt)) || String(q.updatedAt).localeCompare(String(p.updatedAt)));
      return { hits: hits.slice(0, limit), total: hits.length, branches: entries, maps: maps.length };
    },
  });

  api.tool({
    name: 'deep_read', expose: true,
    description: t('Read a deep node (and its descendants). id = ID of a node in the branch, map = if it is in another map. Returns the path at the time, the archiving date, knowledge nodes, and the list of descendants (ID, text, start of the note, tags). full:true also returns the node\'s JSON'),
    params: { id: S, map: S, full: B }, required: ['id'],
    run: (doc, a, ctx) => {
      const map = a.map || ctx.map, hit = entryOf(map, liveOf(map, doc, ctx.map), a.id);
      if (!hit) throw localizedError(t('The deep layer has no such node: {id}', { id: a.id }));
      const e = hit.entry, lines = [];
      (function rec(n, d) {
        const tags = Object.entries(n.meta?.attrs || {}).filter(([k]) => k !== L.SRC).map(([k, v]) => (v === true ? k : `${k}=${String(v).split('\n')[0].slice(0, 30)}`));
        lines.push({ depth: d, id: n.id, text: oneLine(n.text, 200), ...(n.note ? { note: oneLine(n.note, 200) } : {}), ...(tags.length ? { tags } : {}), updatedAt: dateOf(n) });
        for (const k of n.children || []) rec(k, d + 1);
      })(hit.hit.node, 0);
      return {
        map, branch: e.id, sunkAt: e.at, sunkBy: e.by, path: pathStr(e, hit.hit.path),
        knowledge: [...new Set([...(e.knowledgeIds || []), ...(map === ctx.map ? (() => { const k = []; walk(doc.root, (n) => { if (L.sourcesOf(n).includes(e.id)) k.push(n.id); }); return k; })() : [])])].map((id) => { const f = map === ctx.map ? findNode(doc, id) : null; return { id, text: f ? oneLine(f.node.text, 60) : null, live: !!f }; }),
        versions: (e.prev || []).length, nodes: lines,
        // full: JSON of the node and its ancestors at the time (from the root to the parent {id, text}; the window uses
        // them to show the branch color and depth)
        ...(a.full ? { node: hit.hit.node, index: e.index, rootDepth: (e.parentPath || []).length, ancestors: [...(e.parentPath || []), ...hit.hit.path.map((p) => ({ id: p.id, text: oneLine(p.text, 60) }))] } : {}),
      };
    },
  });

  // ---------- Recall (deep in filters; shared/recall.js inserts the branches at their original places) ----------
  /**
   * Copy of a deep branch, without marks of unfinished tidying (candidate, archive), change history, and comment drafts
   * (it is only viewed, so keep the data small)
   */
  const slim = (n, root = false) => {
    const { comments, ...rest } = n, { history, ...system } = n.meta?.system || {}, attrs = { ...(n.meta?.attrs || {}) };
    if (root && L.TRANSIENT.includes(attrs[L.TAG])) delete attrs[L.TAG];
    return { ...rest, meta: { ...n.meta, attrs, system }, children: (n.children || []).map((c) => slim(c)) };
  };
  const deepEntries = (doc, ctx) => activeEntries(ctx.map, liveIds(doc)).map(({ entry: e }) => ({
    id: e.id, at: e.at, parentId: e.parentId, parentPath: (e.parentPath || []).map((p) => ({ id: p.id })), index: e.index, node: slim(e.node, true) }));
  api.extraNodes?.({ id: 'memory', run: deepEntries });
  api.tool({ name: 'deep_entries', description: t('All deep branches (for “Deep only” and “Both” in Recall on the screen. Very large; to search, use filter.deep in query_nodes or deep_search)'), params: {}, run: (doc, _a, ctx) => deepEntries(doc, ctx) });

  // ---------- get_node, get_state, and information attached for AI ----------
  api.nodeInfo({
    id: 'memory', run: (doc, node, ctx) => {
      const src = L.sourcesOf(node);
      if (!src.length) return undefined;
      const byId = new Map(entriesFor(doc, ctx.map, src).map((e) => [e.id, e]));
      return { originals: src.map((id) => { const x = byId.get(id); return x ? { id, text: oneLine(x.node.text, 60), sunkAt: x.at, nodes: L.countNodes(x.node) } : { id, inDeep: false }; }) };
    },
  });
  api.stateInfo({
    id: 'memory', run: (doc, ctx) => {
      const s = L.summary(doc, confOf(doc)), act = activeEntries(ctx.map, liveIds(doc));
      return { memory: { deepBranches: act.length, sinkQueue: s.sink.length, candidates: s.cand.length, doneBranches: s.done.length, tempExpired: s.temp.length } };
    },
  });
  api.context({
    id: 'memory', run: (doc, ctx) => {
      const s = L.summary(doc, confOf(doc)), deep = activeEntries(ctx.map, liveIds(doc)).length;
      const parts = [[deep, tn('{count} deep branches', deep)], [s.sink.length, t('{count} marked “{state}”', { count: s.sink.length, state: L.V.SINK })], [s.cand.length, tn('{count} candidates', s.cand.length)],
        [s.done.length, tn('{count} finished branches', s.done.length)], [s.temp.length, tn('{count} expired temporary nodes', s.temp.length)]].filter(([n]) => n).map(([, text]) => text.in(ctx.locale));
      if (!parts.length) return {};
      const line = t('Memory layers: {state} (memory_status / deep_search. See “Memory layers” in AGENTS.md for how to proceed)', { state: parts.join(' / ') }).in(ctx.locale);
      return { head: [ctx.once('memory', line) ? line : t('Memory layers: no change').in(ctx.locale)] };
    },
  });
}

// Definitions of the operations (tools) on a map document.
// An entry added here can be called from the screen, MCP, HTTP, and the command line.
// { name, description, params (properties of the JSON schema), required[], mutates, run(doc, args, ctx) }
// run is synchronous. ctx = { actor, ts }. Operations with mutates: true are saved and can be undone automatically.
import {
  ulid, walk, findNode, allNodes, touch, normalizeNode, comparator, pathText,
  nodeVector, cosine, textVector, outlineText, briefNode, oneLine, VECTOR_MODEL, flattenAttrs, nestAttrs, attrKeys, WEIGHT_KEY,
  showRules, showFallback, normalizeRule, ruleSummary, RULE_FALLBACK,
  computeSystemAttrs, isSystemKey, computeCalcs, isFormulaValue, closeFormula, cleanLink, linkCanPin, DEEP, attachCalcs, conflictError,
} from '../../shared/model.js';
import { graftDeep, applyNear, filterTest } from '../../shared/recall.js';
import { joinTexts, mergeContents, replaceIds, replaceIdsInAttrs, setLongTag } from '../../shared/splitmerge.js';
import { canonicalArgs } from '../../shared/system-i18n.js';
import { parseAny } from './io.js';
import { isLocalTextFile } from './text-preview.js';
import fs from 'node:fs';
import path from 'node:path';
import { listPlugins, setPlugin, reportPlugins, pluginSummary, pluginNodeInfo, pluginStateInfo, pluginExtraNodes, pluginOn } from './plugins.js';
import { textFor, localizedError } from '../../shared/t.js';

const { t: localized } = textFor(import.meta.url);
const fieldLabels = { text: localized('text'), note: localized('note'), link: localized('link') };

const S = { type: 'string' }, N = { type: 'number' }, B = { type: 'boolean' }, O = { type: 'object' };
const A = (items = S) => ({ type: 'array', items });

function need(doc, id) {
  const f = findNode(doc, id);
  if (!f) throw localizedError(localized('Node not found: {id}', { id }));
  return f;
}
const idsOf = (args) => (args.ids && args.ids.length ? args.ids : args.id ? [args.id] : []);

/** Build a proper node from an input tree {text, children, tags, weight, custom, note, ...} */
function build(spec, ctx) {
  if (typeof spec === 'string') spec = { text: spec };
  const node = { id: ulid(), text: String(spec.text ?? ''), children: [], style: { ...(spec.style || {}) }, meta: {} };
  // tags, weight, custom, and attrs are accepted as shorthand, and normalizeNode merges them into meta.attrs (the
  // earlier icon and icons become icon tags)
  for (const k of ['note', 'link', 'collapsed', 'side', 'icons', 'icon', 'tags', 'weight', 'custom']) if (spec[k] !== undefined) node[k] = spec[k];
  const attrs = spec.attrs ?? spec.meta?.attrs;
  if (attrs) node.attrs = attrs;
  if (spec.meta?.tags) node.tags = spec.meta.tags;
  if (spec.meta?.vector) node.meta.vector = spec.meta.vector;
  normalizeNode(node, ctx.actor, ctx.ts, new Set());
  node.children = (spec.children || []).map((c) => build(c, ctx));
  return node;
}

function applyMeta(node, a, ctx) {
  const m = node.meta, A = m.attrs, ch = [];
  if (a.tags) { for (const k of Object.keys(A)) if (A[k] === true) delete A[k]; for (const t of a.tags) A[String(t)] = true; ch.push('tags'); }
  if (a.addTags) { for (const t of a.addTags) if (A[t] === undefined) A[String(t)] = true; ch.push('+' + a.addTags.join(',')); }
  if (a.removeTags) { for (const t of a.removeTags) delete A[t]; ch.push('-' + a.removeTags.join(',')); }
  if (a.weight !== undefined) { if (a.weight === null || a.weight === '') delete A[WEIGHT_KEY]; else A[WEIGHT_KEY] = Number(a.weight); ch.push(WEIGHT_KEY); }
  const patch = flattenAttrs({ ...(a.custom || {}), ...(a.attrs || {}) });
  if (Object.keys(patch).length) {
    for (const [k, v] of Object.entries(patch)) { if (v === null || v === undefined) delete A[k]; else A[k] = isFormulaValue(v) ? closeFormula(v.trim()) : v; } // Add missing closing parentheses at the end of formulas
    ch.push(Object.keys(patch).join(','));
  }
  if (a.vector !== undefined) {
    if (a.vector === null) delete m.vector;
    else m.vector = Array.isArray(a.vector) ? { model: 'custom', values: a.vector } : a.vector;
    ch.push('vector');
  }
  if (ch.length) touch(node, ctx.actor, 'attrs:' + [...new Set(ch)].join(' ').slice(0, 80), ctx.ts);
}

/**
 * Rename tags inside formulas ([old] to [new], [old/child] to [new/child], and [old@node]). Returns true if anything
 * changed
 */
function renameInFormulas(attrs, map) {
  let changed = false;
  for (const [k, v] of Object.entries(attrs)) {
    if (!isFormulaValue(v)) continue;
    const nv = v.replace(/\[([^\]@]+)(@[^\]]*)?\]/g, (all, key, at) => { const to = map(key.trim()); return to ? `[${to}${at || ''}]` : all; });
    if (nv !== v) { attrs[k] = nv; changed = true; }
  }
  return changed;
}


/**
 * Light form of query_nodes results (the default). Path, dates, and full notes are included only with detail: true
 * (briefNode)
 */
function liteNode(n, parent) {
  const out = { id: n.id, text: n.text.length > 300 ? n.text.slice(0, 300) + '…' : n.text, parentId: parent?.id || null };
  if (n.text.length > 300) out.textTruncated = true; // get_node returns the full text
  if (n.children.length) out.childCount = n.children.length;
  if (Object.keys(n.meta.attrs).length) out.attrs = n.meta.attrs;
  if (n.meta.calc) out.calc = n.meta.calc; // Formula results, saved by the automation of the formula plugin (the formulas are in attrs)
  if (n.style?.color) out.color = n.style.color;
  if (n.note) out.hasNote = true;
  if (n.link) out.link = n.link;
  if (n[DEEP]) out.deep = true; // Node of the deep layer. Move it to the surface with memory_surface to change it
  return out;
}
/**
 * Results of formulas for filters and sorting, or null if the formula plugin is off and formulas are plain text. Only
 * the surface is calculated.
 */
const calcsOf = (doc) => (pluginOn(doc, 'formula') ? computeCalcs(doc) : null);
/** Detailed form of a node, with the same mark for deep nodes as in the short form */
const fullNode = (doc, n, found) => { const o = briefNode(doc, n, found); if (n[DEEP]) o.deep = true; return o; };
/** A copy with the branches of the deep layer inserted, or the same doc without them */
const withDeep = (doc, ctx) => graftDeep(doc, pluginExtraNodes(doc, ctx))?.doc || doc;

/** Collapse or expand a node. Nothing is written if it already is so, because that would leave an empty step in the undo history. */
function fold(node, collapsed) {
  if (!!node.collapsed === !!collapsed) return false;
  node.collapsed = !!collapsed;
  return true;
}

export const tools = [
  // ---------- Reading ----------
  {
    name: 'get_map', description: localized('Read the complete map document, including nodes and map settings.'),
    params: {}, run: (doc) => doc,
  },
  {
    name: 'get_outline', description: localized('Read an indented outline of the map or one branch by nodeId. Use depth to limit levels and meta to include extra metadata.'),
    params: { nodeId: S, depth: N, meta: B },
    run: (doc, a, ctx) => outlineText(doc, { ...a, locale: ctx?.locale }),
  },
  {
    name: 'get_node', description: localized('Read one node by ID, including its parents, children, tags, dates, groups, system tags, and extension data.'),
    params: { id: S }, required: ['id'],
    run: (doc, a, ctx) => {
      const f = need(doc, a.id);
      const { children, ...rest } = f.node;
      const plugins = pluginNodeInfo(doc, f.node, ctx); // Information added by plugins (api.nodeInfo in server.js)
      return { ...rest, ...(plugins ? { plugins } : {}), attrsTree: nestAttrs(rest.meta.attrs), systemTags: computeSystemAttrs(doc).get(a.id), path: pathText(f), parentId: f.parent?.id || null, index: f.index, children: children.map((c) => ({ id: c.id, text: oneLine(c.text) })), groups: doc.groups.filter((g) => g.nodeIds.includes(a.id)).map((g) => ({ id: g.id, name: g.name })) };
    },
  },
  {
    name: 'query_nodes', description: localized('Find nodes using filter and sort. The default result contains IDs, text summaries, parent IDs, tags, color, and child counts. Use detail:true for paths, dates, notes, and groups. Conditions accept eq, ne, gt, gte, lt, lte, contains, and exists. Formulas compare by their results. createdAfter, updatedAfter, and eitherAfter (and Before) accept YYYY-MM-DD or YYYY-MM-DDTHH:MM. To recall, use deep:true (surface and deep layers) or deep:"only", near:{id, up} (origin and number of levels above, or "all"), when, span (days, "15m", or "3h"), dateBy (updated, created, or either), and limit. sort.by "near" puts the strongest connections first. Deep results have deep:true. Read them with deep_read, and call memory_surface before changing them.'),
    params: { filter: O, sort: O, limit: N, detail: B },
    run: (doc, a, ctx) => {
      const calcs = a.filter || a.sort ? calcsOf(doc) : null;
      if (a.filter?.deep) doc = withDeep(doc, ctx);
      let list = [];
      const sysMap = attachCalcs(applyNear(doc, computeSystemAttrs(doc), a.filter?.near?.id), doc, calcs), parentOf = new Map();
      const test = filterTest(a.filter, doc, sysMap, a.sort);
      walk(doc.root, (n, parent) => { parentOf.set(n.id, parent); if (test(n)) list.push(n); });
      const c = comparator(a.sort, sysMap);
      if (c) list.sort(c);
      const total = list.length;
      list = list.slice(0, a.limit || 100);
      return { total, nodes: list.map((n) => (a.detail ? fullNode(doc, n) : liteNode(n, parentOf.get(n.id)))) };
    },
  },
  {
    name: 'map_summary', description: localized('Read map statistics, tag definitions, groups, and saved views. Pass ids for summaries of selected nodes.'),
    params: { ids: A() },
    run: (doc, a, ctx) => {
      const attrs = {}, authors = {};
      let count = 0, maxDepth = 0;
      walk(doc.root, (n, _p, d) => {
        count++; maxDepth = Math.max(maxDepth, d);
        for (const k of Object.keys(n.meta.attrs)) attrs[k] = (attrs[k] || 0) + 1;
        authors[n.meta.system.createdBy] = (authors[n.meta.system.createdBy] || 0) + 1;
      });
      return {
        title: doc.title, rootId: doc.root.id, nodeCount: count, maxDepth, attrs, authors,
        attrDefs: doc.schema.attrs,
        groups: doc.groups.map((g) => ({ id: g.id, name: g.name, kind: g.kind, color: g.color, count: g.nodeIds.length })),
        relations: doc.relations.length,
        savedViews: doc.views.map((v) => ({ id: v.id, name: v.name })),
        ...pluginStateInfo(doc, ctx), // Entries added by plugins, such as refs from references and pendingComments from comments to AI (plugins/<name>/server.js)
        plugins: pluginSummary(doc, ctx?.map),
        nodes: (() => {
          let deepDoc = null; // Look for nodes that are not on the surface in the deep layer, for example when a deep node is selected
          return (a.ids || []).map((id) => {
            const f = findNode(doc, id);
            if (f) return briefNode(doc, f.node, f);
            deepDoc ||= withDeep(doc, ctx);
            const d = findNode(deepDoc, id);
            return d ? fullNode(deepDoc, d.node, d) : { id, missing: true };
          });
        })(),
      };
    },
  },

  // ---------- Plugins (server/core/plugins.js, app/plugins.js) ----------
  {
    name: 'plugin_list', description: localized('List extensions with their enablement, dependencies, permissions, and status for the map.'),
    params: {},
    run: (doc, _a, ctx) => listPlugins(doc, ctx?.map, ctx?.locale),
  },
  {
    name: 'plugin_set', mutates: true,
    description: localized('Enable, disable, or configure a map extension. Users grant required permissions in the browser.'),
    params: { id: S, on: B, settings: O, withRequires: B, withDependents: B, approve: B }, required: ['id'],
    run: (doc, a, ctx) => setPlugin(doc, a, ctx.actor),
  },
  {
    name: 'plugin_report', description: localized('Report current extension status from the browser.'),
    params: { reports: A(O) }, required: ['reports'],
    run: (_doc, a, ctx) => reportPlugins(ctx?.map, a.reports),
  },

  // ---------- Editing nodes ----------
  {
    name: 'add_node', mutates: true,
    description: localized('Add a node under parentId, optionally with an index, tags, note, color, and nested children.'),
    params: { parentId: S, text: S, index: N, note: S, link: S, tags: A(), attrs: O, style: O, side: S, children: A(O) },
    run: (doc, a, ctx) => {
      const p = need(doc, a.parentId || doc.root.id).node;
      const node = build(a, ctx);
      const i = a.index === undefined || a.index === null ? p.children.length : Math.max(0, Math.min(p.children.length, a.index));
      p.children.splice(i, 0, node);
      if (p.collapsed) p.collapsed = false;
      const ids = []; walk(node, (n) => { ids.push(n.id); });
      return { id: node.id, created: ids.length, ids };
    },
  },
  {
    name: 'add_outline', mutates: true,
    description: localized('Add nodes from an indented Markdown list, optionally under parentId.'),
    params: { parentId: S, markdown: S }, required: ['markdown'],
    run: (doc, a, ctx) => {
      const p = need(doc, a.parentId || doc.root.id).node;
      const nodes = parseAny('markdown', a.markdown).map((t) => build(t, ctx));
      p.children.push(...nodes);
      if (p.collapsed) p.collapsed = false;
      let n = 0; nodes.forEach((x) => walk(x, () => { n++; }));
      return { created: n, topIds: nodes.map((x) => x.id) };
    },
  },
  {
    name: 'update_node', mutates: true,
    description: localized('Update node text, note, link, color, pin settings, or other supported fields by ID. Pass expect:{text, note, link} with the contents that you read to stop if they changed since.'),
    params: { id: S, text: S, note: S, link: S, collapsed: B, side: S, style: O, notePinned: B, textPinned: B, linkPinned: B, expect: O }, required: ['id'],
    run: (doc, a, ctx) => {
      const n = need(doc, a.id).node, ch = [];
      for (const k of ['text', 'note', 'link']) { // Check each field. A change to another tag or only the note does not stop the update
        const now = n[k] ?? '';
        if (a[k] !== undefined && a.expect?.[k] !== undefined && now !== (a.expect[k] ?? '') && now !== (a[k] ?? '')) throw conflictError(fieldLabels[k]);
      }
      // Check before changing anything, because failing halfway would leave the screen and the saved contents
      // different
      const willNote = a.note !== undefined ? a.note : n.note;
      if (a.notePinned && !willNote) throw localizedError(localized('Enter a note before pinning it'));
      if (typeof a.link === 'string') a = { ...a, link: cleanLink(a.link) };
      const willLink = a.link !== undefined ? a.link : n.link;
      const checkLink = a.linkPinned || (n.linkPinned && willLink !== n.link);
      const canPin = !checkLink || linkCanPin(willLink) || isLocalTextFile(willLink);
      if (a.linkPinned && !canPin) throw localizedError(localized('Pin links to images, Markdown, or readable text files'));
      for (const k of ['text', 'note', 'link', 'side']) {
        if (a[k] !== undefined && a[k] !== n[k]) { if (a[k] === null || a[k] === '') { if (k === 'text') n.text = ''; else delete n[k]; } else n[k] = a[k]; ch.push(k); }
      }
      // An empty note has nothing to show, so unpin it too
      if (!n.note && n.notePinned) { delete n.notePinned; ch.push('notePinned'); }
      if (a.notePinned !== undefined && !!a.notePinned !== !!n.notePinned) {
        if (a.notePinned) n.notePinned = true; else delete n.notePinned;
        ch.push('notePinned');
      }
      // Unpin the link too if its new target is not a file that can be shown.
      if (n.linkPinned && !canPin) { delete n.linkPinned; ch.push('linkPinned'); }
      if (a.linkPinned !== undefined && !!a.linkPinned !== !!n.linkPinned) {
        if (a.linkPinned) n.linkPinned = true; else delete n.linkPinned;
        ch.push('linkPinned');
      }
      if (a.textPinned !== undefined && !!a.textPinned !== !!n.textPinned) {
        if (a.textPinned) n.textPinned = true; else delete n.textPinned;
        ch.push('textPinned');
      }
      if (a.style) {
        const { icon, ...st } = a.style; // Turn the earlier style.icon into an icon tag
        if (icon && n.meta.attrs[icon] === undefined) { n.meta.attrs[String(icon)] = true; ch.push('attrs'); }
        for (const [k, v] of Object.entries(st)) { if (v === null || v === '') delete n.style[k]; else n.style[k] = v; }
        if (Object.keys(st).length) ch.push('style');
      }
      if (ch.length) touch(n, ctx.actor, ch.join('+'), ctx.ts);
      if (a.collapsed !== undefined) fold(n, a.collapsed); // Collapsing is display state, so it is not recorded in the history
      return { id: n.id, changed: ch };
    },
  },
  {
    name: 'set_collapsed', mutates: true,
    description: localized('Expand or collapse the specified branches, or update collapsed state at a given depth.'),
    params: { ids: A(), collapsed: B, depth: N },
    run: (doc, a) => {
      let c = 0;
      if (a.depth !== undefined) walk(doc.root, (n, _p, d) => { if (fold(n, d >= a.depth && n.children.length > 0)) c++; });
      else if (a.ids?.length) for (const id of a.ids) { if (fold(need(doc, id).node, a.collapsed)) c++; }
      else walk(doc.root, (n) => { if (n !== doc.root || !a.collapsed) { if (fold(n, a.collapsed && n.children.length > 0)) c++; } });
      return { changed: c };
    },
  },
  {
    name: 'reveal_node', mutates: true,
    description: localized('Open collapsed ancestors so a node can be shown.'),
    params: { id: S }, required: ['id'],
    run: (doc, a) => { const f = need(doc, a.id); f.path.forEach((p) => fold(p, false)); return { ok: true }; },
  },
  {
    name: 'move_node', mutates: true,
    description: localized('Move a node and its descendants to a new parent and optional index.'),
    params: { id: S, parentId: S, index: N }, required: ['id', 'parentId'],
    run: (doc, a, ctx) => {
      const f = need(doc, a.id);
      if (!f.parent) throw localizedError(localized('The root node cannot be moved'));
      const t = need(doc, a.parentId);
      if (t.node === f.node || t.path.includes(f.node)) throw localizedError(localized('A node cannot move under itself or its descendants'));
      let i = a.index === undefined || a.index === null ? t.node.children.length : a.index;
      if (t.node === f.parent && f.index < i) i--; // Reordering within the same parent
      f.parent.children.splice(f.index, 1);
      i = Math.max(0, Math.min(t.node.children.length, i));
      t.node.children.splice(i, 0, f.node);
      if (t.node !== f.parent) { delete f.node.side; touch(f.node, ctx.actor, 'move', ctx.ts); }
      return { id: f.node.id, parentId: t.node.id, index: i };
    },
  },
  {
    name: 'delete_node', mutates: true,
    description: localized('Delete the specified node or nodes and their descendants. The root node is protected.'),
    params: { id: S, ids: A() },
    run: (doc, a) => {
      let removed = 0;
      for (const id of idsOf(a)) {
        const f = findNode(doc, id);
        if (!f) continue;
        if (!f.parent) throw localizedError(localized('The root node cannot be deleted'));
        walk(f.node, () => { removed++; });
        f.parent.children.splice(f.index, 1);
      }
      const alive = new Set(allNodes(doc).map((n) => n.id));
      for (const g of doc.groups) g.nodeIds = g.nodeIds.filter((i) => alive.has(i));
      doc.relations = doc.relations.filter((r) => alive.has(r.from) && alive.has(r.to));
      return { removed };
    },
  },
  {
    name: 'split_node', mutates: true,
    description: localized('Split a node into several. parts are the texts: the first stays on the node with its tags, note, link, and children, and the others become siblings right after it (children, if it is the root). Pass expect:{text} with the text that you read to stop if it changed since.'),
    params: { id: S, parts: A(), expect: O }, required: ['id', 'parts'],
    run: (doc, a, ctx) => {
      const { node, parent, index } = need(doc, a.id);
      if (a.expect?.text !== undefined && node.text !== a.expect.text) throw conflictError(fieldLabels.text);
      const parts = (Array.isArray(a.parts) ? a.parts : []).map(String).filter((s) => s.trim());
      if (parts.length < 2) throw localizedError(localized('Splitting needs at least two parts with text'));
      node.text = parts[0];
      setLongTag(node.meta.attrs, node.text);
      touch(node, ctx.actor, 'split', ctx.ts);
      const added = parts.slice(1).map((text) => build({ text, ...(node.side && parent ? { side: node.side } : {}) }, ctx));
      for (const n of added) setLongTag(n.meta.attrs, n.text);
      if (parent) parent.children.splice(index + 1, 0, ...added);
      else { node.children.unshift(...added); node.collapsed = false; }
      return { id: node.id, ids: [node.id, ...added.map((n) => n.id)] };
    },
  },
  {
    name: 'merge_nodes', mutates: true,
    description: localized('Merge nodes into the first of ids. Their texts are joined with separator (a line break by default), or text sets the result. Children, tags, notes, comments, relations, and groups move to that node. Where tags, links, or colors differ, the first node keeps its own, and lost lists the values that disappear. Pass expect:{node ID: text} to stop if a text changed since.'),
    params: { ids: A(), separator: S, text: S, expect: O }, required: ['ids'],
    run: (doc, a, ctx) => {
      const ids = [...new Set(a.ids || [])], nodes = ids.map((id) => need(doc, id).node), [first, ...rest] = nodes;
      if (nodes.length < 2) throw localizedError(localized('Select at least two nodes to merge'));
      if (need(doc, first.id).path.some((p) => p !== first && rest.includes(p))) throw localizedError(localized('A node cannot be merged into its own descendant. Put the upper node first.'));
      if (nodes.some((n) => a.expect?.[n.id] !== undefined && n.text !== a.expect[n.id])) throw conflictError(fieldLabels.text);
      const { attrs, style, link, linkPinned, note, comments, notePinned, textPinned, moved, lost, linesLost } = mergeContents(nodes, doc.relations);
      first.text = a.text !== undefined ? String(a.text) : joinTexts(nodes.map((n) => n.text), a.separator ?? '\n');
      setLongTag(attrs, first.text);
      first.meta.attrs = attrs;
      first.style = style;
      for (const [key, value] of Object.entries({ link, linkPinned: link && linkPinned, note, notePinned, textPinned })) { if (value) first[key] = value; else delete first[key]; }
      if (comments.length) first.comments = comments;
      // Children take the place of a merged child, and otherwise go to the end
      for (const n of rest) {
        const { parent, index } = need(doc, n.id), kids = n.children;
        parent.children.splice(index, 1);
        if (parent === first) first.children.splice(index, 0, ...kids); else first.children.push(...kids);
        for (const c of kids) { delete c.side; if (!rest.includes(c)) touch(c, ctx.actor, 'move', ctx.ts); }
      }
      touch(first, ctx.actor, 'merge', ctx.ts);
      // Whatever pointed to a merged node now points to the remaining one
      const map = new Map(rest.map((n) => [n.id, first.id])), to = (id) => map.get(id) ?? id, seen = new Map(); // Line → whether it was moved here
      for (const g of doc.groups) g.nodeIds = [...new Set(g.nodeIds.map(to))];
      doc.relations = doc.relations.filter((r) => {
        const changed = map.has(r.from) || map.has(r.to);
        r.from = to(r.from); r.to = to(r.to);
        const key = JSON.stringify([r.from, r.to, r.label || '', r.color || '']), before = seen.get(key);
        seen.set(key, changed);
        return !(changed && r.from === r.to) && !(before || (changed && before === false)); // Two equal lines that were already there both stay
      });
      walk(doc.root, (n) => { if (replaceIdsInAttrs(n.meta.attrs, map) && n !== first) touch(n, ctx.actor, 'attrs', ctx.ts); });
      doc.views = replaceIds(doc.views, map);
      if (Array.isArray(doc.settings?.showRules)) doc.settings.showRules = replaceIds(doc.settings.showRules, map);
      return { id: first.id, removed: rest.map((n) => n.id), moved, lost, ...(linesLost ? { linesLost } : {}) };
    },
  },
  {
    name: 'sort_children', mutates: true,
    description: localized('Change the saved order of child nodes by a field and direction. Pass recursive:true to apply to descendants.'),
    params: { id: S, by: S, dir: S, recursive: B }, required: ['by'],
    run: (doc, a) => {
      const c = comparator({ by: a.by, dir: a.dir }, attachCalcs(computeSystemAttrs(doc), doc, calcsOf(doc)));
      if (!c) throw localizedError(localized('Invalid by value for sorting'));
      const start = need(doc, a.id || doc.root.id).node;
      const one = (n) => { n.children.sort(c); if (n === doc.root) n.children.forEach((x) => delete x.side); };
      if (a.recursive) walk(start, one); else one(start);
      return { ok: true };
    },
  },
  {
    name: 'balance_sides', mutates: true,
    description: localized('Rebalance the root\'s branches between the left and right sides of the map.'),
    params: {},
    run: (doc) => { doc.root.children.forEach((c) => delete c.side); return { ok: true }; },
  },

  // ---------- Metadata ----------
  {
    name: 'set_meta', mutates: true,
    description: localized('Set tags and values on nodes. Use null to remove an attribute, true for a tag without a value, or a number for a weight.'),
    params: { id: S, ids: A(), attrs: O, tags: A(), addTags: A(), removeTags: A(), weight: { type: ['number', 'null'] }, custom: O, vector: {} },
    run: (doc, a, ctx) => {
      const ids = idsOf(a);
      if (!ids.length) throw localizedError(localized('Specify id or ids'));
      // System tags follow from the position and state, so they cannot be added or changed
      const keys = [...Object.keys(flattenAttrs(a.attrs || {})), ...(a.tags || []), ...(a.addTags || []), ...(a.removeTags || [])];
      const bad = keys.find((k) => isSystemKey(k));
      if (bad) throw localizedError(localized('“{value1}” is a read-only system tag based on node position or update time', { value1: bad }));
      for (const id of ids) applyMeta(need(doc, id).node, a, ctx);
      return { updated: ids.length };
    },
  },
  {
    name: 'define_attr', mutates: true,
    description: localized('Define a tag\'s type, color, options, icon, or display settings.'),
    params: { key: S, type: S, show: { type: ['boolean', 'null'] }, color: S, icon: { type: ['string', 'null'] }, options: A(), optionColors: { type: ['object', 'null'] }, label: S, step: { type: ['number', 'null'] }, min: { type: ['number', 'null'] }, max: { type: ['number', 'null'] }, remove: B, createOnly: B }, required: ['key'],
    run: (doc, a) => {
      const defs = doc.schema.attrs;
      if (a.createOnly && (isSystemKey(a.key) || attrKeys(doc).has(a.key))) throw localizedError(localized('The name “{value1}” is already in use', { value1: a.key }));
      if (a.remove) { delete defs[a.key]; return defs; }
      if (isSystemKey(a.key) && ['type', 'options', 'step', 'min', 'max'].some((k) => a[k] !== undefined)) throw localizedError(localized('System tags have fixed types and choices. You can change their color, display name, or visibility.'));
      const d = { ...(defs[a.key] || {}) };
      for (const k of ['type', 'color', 'icon', 'options', 'label', 'step', 'min', 'max']) if (a[k] !== undefined) { if (a[k] === null || a[k] === '') delete d[k]; else d[k] = a[k]; }
      if (a.show !== undefined) { if (a.show === null) delete d.show; else d.show = !!a.show; }
      if (a.optionColors !== undefined) {
        // Merge colors per value into the existing ones (null removes the color of that value)
        const oc = a.optionColors === null ? {} : { ...(d.optionColors || {}) };
        for (const [v, c] of Object.entries(a.optionColors || {})) { if (c === null || c === '') delete oc[v]; else oc[v] = String(c); }
        if (Object.keys(oc).length) d.optionColors = oc; else delete d.optionColors;
      }
      defs[a.key] = d;
      return defs;
    },
  },
  {
    name: 'rename_attr', mutates: true,
    description: localized('Rename a tag or move it to a different tag hierarchy path.'),
    params: { from: S, to: S, noMerge: B }, required: ['from', 'to'],
    run: (doc, a, ctx) => {
      if (isSystemKey(a.from) || isSystemKey(a.to)) throw localizedError(localized('Names starting with System/ are reserved and cannot be renamed or used for other tags'));
      const map = (k) => (k === a.from ? a.to : k.startsWith(a.from + '/') ? a.to + k.slice(a.from.length) : null);
      if (a.noMerge) {
        const keys = attrKeys(doc);
        if (!keys.has(a.from)) throw localizedError(localized('Could not find “{value1}”. Reopen the tag settings.', { value1: a.from }));
        for (const key of keys) {
          const to = map(key);
          if (to && keys.has(to) && !map(to)) throw localizedError(localized('The name “{value1}” is already in use', { value1: to }));
        }
      }
      const conv = (obj) => { let n = 0; const out = {}; for (const [k, v] of Object.entries(obj)) { const nk = map(k); if (nk) n++; out[nk || k] = v; } return [out, n]; };
      let nodes = 0;
      walk(doc.root, (n) => { const [o, c] = conv(n.meta.attrs); if (renameInFormulas(o, map)) { n.meta.attrs = o; if (!c) touch(n, ctx.actor, `formula:rename ${a.from}→${a.to}`, ctx.ts); } if (c) { n.meta.attrs = o; nodes++; touch(n, ctx.actor, `attrs:rename ${a.from}→${a.to}`, ctx.ts); } });
      doc.schema.attrs = conv(doc.schema.attrs)[0];
      if (doc.attrComments) doc.attrComments = conv(doc.attrComments)[0]; // Move comments on the tag to the new name as well
      if (Array.isArray(doc.settings?.showRules)) {
        for (const rule of doc.settings.showRules) {
          const target = rule?.target;
          if (target?.kind !== 'tag' || typeof target.key !== 'string') continue;
          target.key = map(target.key) || target.key;
        }
      }
      return { renamedNodes: nodes };
    },
  },
  {
    name: 'remove_attr', mutates: true,
    description: localized('Remove a tag definition and its values from the map.'),
    params: { key: S }, required: ['key'],
    run: (doc, a, ctx) => {
      const hit = (k) => k === a.key || k.startsWith(a.key + '/');
      let nodes = 0;
      walk(doc.root, (n) => { const ks = Object.keys(n.meta.attrs).filter(hit); if (ks.length) { ks.forEach((k) => delete n.meta.attrs[k]); nodes++; touch(n, ctx.actor, 'attrs:-' + a.key, ctx.ts); } });
      for (const k of Object.keys(doc.schema.attrs)) if (hit(k)) delete doc.schema.attrs[k];
      if (doc.attrComments) { for (const k of Object.keys(doc.attrComments)) if (hit(k)) delete doc.attrComments[k]; if (!Object.keys(doc.attrComments).length) delete doc.attrComments; }
      return { removedFromNodes: nodes };
    },
  },

  {
    name: 'get_show_rules', description: localized('Read map-wide rules that determine which tags appear on nodes.'),
    params: {},
    run: (doc, _args, ctx) => ({ rules: showRules(doc).map((r) => ({ ...r, summary: ruleSummary(r, (id) => oneLine(findNode(doc, id)?.text || id, 20), ctx?.locale) })), fallback: showFallback(doc) }),
  },
  {
    name: 'set_show_rules', mutates: true,
    description: localized('Replace the tag display rules. The first matching rule controls each tag.'),
    params: { rules: { type: 'array', items: { type: 'object' } }, fallback: S },
    run: (doc, a) => {
      if (a.rules !== undefined) {
        if (!Array.isArray(a.rules)) throw localizedError(localized('rules must be an array'));
        for (const r of a.rules) if (r?.branch && !findNode(doc, r.branch)) throw localizedError(localized('No node matches branch: {value1}', { value1: r.branch }));
        doc.settings.showRules = a.rules.map(normalizeRule);
        doc.settings.sysRulesInit = true; // From now on, the standard rules for system tags also follow the list, so deleted ones stay deleted
      }
      if (a.fallback !== undefined) {
        if (!RULE_FALLBACK.includes(a.fallback)) throw localizedError(localized('fallback must be hide or show'));
        if (a.fallback === 'hide') delete doc.settings.showFallback; else doc.settings.showFallback = a.fallback;
      }
      return { rules: showRules(doc).length, fallback: showFallback(doc) };
    },
  },

  // ---------- Groups and relations ----------
  {
    name: 'create_group', mutates: true,
    description: localized('Create a group containing node IDs. Supported kinds are boundary, summary, and set.'),
    params: { name: S, kind: S, nodeIds: A(), color: S, note: S }, required: ['name', 'nodeIds'],
    run: (doc, a) => {
      a.nodeIds.forEach((id) => need(doc, id));
      const g = { id: ulid(), name: a.name, kind: a.kind || 'boundary', color: a.color || '#f59e0b', nodeIds: [...new Set(a.nodeIds)] };
      if (a.note) g.note = a.note;
      doc.groups.push(g);
      return g;
    },
  },
  {
    name: 'update_group', mutates: true,
    description: localized('Update a group\'s name, color, members, or other properties.'),
    params: { id: S, name: S, kind: S, color: S, note: S, nodeIds: A(), addNodeIds: A(), removeNodeIds: A() }, required: ['id'],
    run: (doc, a) => {
      const g = doc.groups.find((x) => x.id === a.id || x.name === a.id);
      if (!g) throw localizedError(localized('Group not found: {value1}', { value1: a.id }));
      for (const k of ['name', 'kind', 'color', 'note']) if (a[k] !== undefined) g[k] = a[k];
      if (a.nodeIds) g.nodeIds = a.nodeIds;
      if (a.addNodeIds) g.nodeIds = [...new Set([...g.nodeIds, ...a.addNodeIds])];
      if (a.removeNodeIds) g.nodeIds = g.nodeIds.filter((i) => !a.removeNodeIds.includes(i));
      g.nodeIds.forEach((id) => need(doc, id));
      return g;
    },
  },
  {
    name: 'delete_group', mutates: true, description: localized('Delete a group while retaining its nodes.'),
    params: { id: S }, required: ['id'],
    run: (doc, a) => { const n = doc.groups.length; doc.groups = doc.groups.filter((x) => x.id !== a.id && x.name !== a.id); return { removed: n - doc.groups.length }; },
  },
  {
    name: 'add_relation', mutates: true, description: localized('Connect two nodes with a relation line and optional label.'),
    params: { from: S, to: S, label: S, color: S }, required: ['from', 'to'],
    run: (doc, a) => { need(doc, a.from); need(doc, a.to); const r = { id: ulid(), from: a.from, to: a.to, ...(a.label ? { label: a.label } : {}), ...(a.color ? { color: a.color } : {}) }; doc.relations.push(r); return r; },
  },
  {
    name: 'update_relation', mutates: true, description: localized('Change a relation\'s endpoints or label.'),
    params: { id: S, label: S, color: S, reverse: B }, required: ['id'],
    run: (doc, a) => {
      const r = doc.relations.find((x) => x.id === a.id);
      if (!r) throw localizedError(localized('Relationship not found: {value1}', { value1: a.id }));
      if (a.label !== undefined) { if (String(a.label).trim()) r.label = String(a.label).trim(); else delete r.label; }
      if (a.color !== undefined) { if (a.color) r.color = a.color; else delete r.color; }
      if (a.reverse) [r.from, r.to] = [r.to, r.from];
      return r;
    },
  },
  {
    name: 'delete_relation', mutates: true, description: localized('Remove a relation by ID.'),
    params: { id: S }, required: ['id'],
    run: (doc, a) => { const n = doc.relations.length; doc.relations = doc.relations.filter((r) => r.id !== a.id); return { removed: n - doc.relations.length }; },
  },

  // ---------- Saved views ----------
  {
    name: 'save_view', mutates: true,
    description: localized('Save a named view with its layout, filter, and sort.'),
    params: { name: S, view: S, layout: S, filter: O, sort: O }, required: ['name'],
    run: (doc, a) => {
      let v = doc.views.find((x) => x.name === a.name);
      if (!v) { v = { id: ulid(), name: a.name }; doc.views.push(v); }
      for (const k of ['view', 'layout', 'filter', 'sort']) if (a[k] !== undefined) v[k] = a[k];
      return v;
    },
  },
  {
    name: 'delete_view', mutates: true, description: localized('Delete a saved view.'),
    params: { id: S }, required: ['id'],
    run: (doc, a) => { const n = doc.views.length; doc.views = doc.views.filter((v) => v.id !== a.id && v.name !== a.id); return { removed: n - doc.views.length }; },
  },
  {
    name: 'set_title', mutates: true, description: localized('Set the map title and update its root node text.'),
    params: { title: S }, required: ['title'],
    run: (doc, a) => { doc.root.text = String(a.title); doc.title = doc.root.text; return { title: doc.title }; },
  },
];

// Tags can also be given by their English names (Diagram/Type). Maps store one name, whatever the language.
for (const tool of tools) {
  const { run } = tool;
  tool.run = (doc, a, ctx) => run(doc, canonicalArgs(doc, a), ctx);
}
export const toolMap = new Map(tools.map((t) => [t.name, t]));

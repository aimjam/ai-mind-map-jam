// Select deep originals by branch and apply only the checked contents to the knowledge.
import { createHash } from 'node:crypto';
import { localizedError, textFor } from '../../shared/t.js';

const { t } = textFor(import.meta.url);

const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const words = (s) => s.toLowerCase().split(/\s+/).filter(Boolean);
const dayFormat = new Intl.DateTimeFormat('sv-SE');
const dayOf = (ms) => dayFormat.format(ms);
const attrs = (n) => n.meta?.attrs || {};
const sys = (n) => n.meta?.system || {};
const stamp = (s) => Date.parse(s) || 0;
const matchesTag = (n, c) => Object.hasOwn(attrs(n), c.key)
  && (c.value == null || [].concat(attrs(n)[c.key]).some((v) => String(v) === String(c.value)));

// When a file is read again and its records are replaced, the old index can be discarded.
const summaries = new WeakMap();
function summary(entry, L, walk) {
  if (summaries.has(entry)) return summaries.get(entry);
  const root = entry.node, author = sys(root).createdBy || '';
  let updated = 0;
  const nodes = [];
  walk(root, (n, _p, depth) => {
    updated = Math.max(updated, stamp(sys(n).updatedAt || sys(n).createdAt));
    nodes.push({ n, depth });
  });
  const s = { entry, nodes, updated, created: stamp(sys(root).createdAt), sunk: stamp(entry.at), author };
  // Build the search text and body only for originals that need them. Never pass comment drafts, internal history, or
  // reference IDs.
  s.body = () => {
    if (s.text === undefined) {
      s.text = nodes.map(({ n, depth }) => {
        const tags = Object.entries(attrs(n)).filter(([k, v]) => k !== L.SRC && !(k === L.TAG && L.TRANSIENT.includes(v)));
        return '  '.repeat(depth) + '- ' + [n.text, n.note, n.link, ...tags.map(([k, v]) => v === true ? k : k + '=' + v)].filter(Boolean).join('\n' + '  '.repeat(depth + 1));
      }).join('\n');
      s.chars = 0;
      for (const _ of s.text) s.chars++;
      s.version = digest([s.text, updated]);
    }
    return s.text;
  };
  summaries.set(entry, s);
  return s;
}

function filtered(entries, filters, ctx, L, walk, state, history = false, asLinked = false) {
  const { days, until, author, order, tags } = filters;
  const now = Date.parse(ctx.ts);
  const since = days ? dayOf(now - (days - 1) * 86400000) : filters.since;
  const end = days ? dayOf(now) : until;
  const include = words(filters.query), exclude = words(filters.exclude);
  const matches = [];
  for (const item of entries) {
    const { entry } = item;
    const s = summary(entry, L, walk);
    if (author !== 'all' && !(author === 'ai' ? /^ai(:|$)/i.test(s.author) : s.author === author)) continue;
    if (since || until || days) {
      const time = history ? s.sunk : s.updated;
      if (!time) continue;
      const date = dayOf(time);
      if ((since && date < since) || (end && date > end)) continue;
    }
    if (tags.some((c) => s.nodes.some(({ n }) => matchesTag(n, c)) === !!c.exclude)) continue;
    if (include.length || exclude.length) {
      const hay = s.search ??= s.body().toLowerCase();
      if (!include.every((term) => hay.includes(term)) || exclude.some((term) => hay.includes(term))) continue;
    }
    if (filters.changesOnly && state.merged?.[entry.id]) {
      s.body();
      if (state.merged[entry.id] === s.version) continue;
    }
    matches.push({ ...item, summary: s });
  }
  if (!asLinked) matches.sort(({ summary: a }, { summary: b }) => b[order] - a[order] || b.sunk - a.sunk || a.entry.id.localeCompare(b.entry.id));
  return matches;
}

// The window and the history use the same filters. Contents are read one at a time when shown.
export function registerBrowser(api, L, { files, liveOf, deepMaps }) {
  const { walk, findNode, oneLine } = api.model;
  api.tool({
    name: 'browse_originals', description: t('List originals with filters. id = knowledge, history=true = history filtered by archiving date. offset and size select the page. filters are the same as in retrieve_originals.'),
    params: { id: { type: 'string' }, ids: { type: 'array', items: { type: 'string' } }, history: { type: 'boolean' }, all: { type: 'boolean' }, linked: { type: 'boolean' }, filters: { type: 'object' }, offset: { type: 'number' }, size: { type: 'number' } },
    run(doc, a, ctx) {
      const node = a.id ? findNode(doc, a.id)?.node : null;
      if (a.id && !node) throw localizedError(t('Knowledge not found'));
      const ids = a.ids || (node ? L.sourcesOf(node) : null);
      const order = ids && new Map(ids.map((id, i) => [id, i]));
      const filters = L.retrievalFilters({ order: 'sunk' }, a.filters);
      const rows = [];
      for (const map of a.all && !ids ? new Set([ctx.map, ...deepMaps()]) : [ctx.map]) {
        const live = liveOf(map, doc, ctx.map);
        for (const file of files(map)) {
          if (file.error) throw localizedError(t('Could not read the deep layer: {file}', { file: file.name }));
          for (const entry of file.data.entries) {
            if (!entry?.node || (order && !order.has(entry.id))) continue;
            const surface = live.has(entry.id);
            if (!surface || a.history) rows.push({ map, entry, surface });
          }
        }
      }
      if (order && a.linked) rows.sort((a,b) => order.get(a.entry.id) - order.get(b.entry.id));
      const matches = filtered(rows, filters, ctx, L, walk, node?.meta.memory || {}, a.history, order && a.linked);
      const size = Math.max(1, Math.min(100, Math.floor(a.size || filters.limit)));
      const offset = Math.max(0, Math.min(Math.floor(a.offset || 0), Math.max(0, matches.length - 1)));
      return { total: matches.length, offset, size, items: matches.slice(offset, offset + size).map(({ entry: e, summary: s, map, surface }) => ({
        id: e.id, map, surface, text: oneLine(e.node.text, 100), at: e.at, by: e.by, nodes: s.nodes.length,
        path: (e.parentPath || []).map((n) => n.text).join(' > '), versions: e.prev?.length || 0,
      })) };
    },
  });
}

export function registerRetrieval(api, L, entriesFor) {
  const { findNode, touch, oneLine, walk } = api.model;
  function knowledge(doc, id) {
    const n = findNode(doc, id)?.node;
    if (!n || !L.sourcesOf(n).length) throw localizedError(t('Choose a knowledge node that has originals (Memory/Originals)'));
    return n;
  }
  function select(doc, a, ctx) {
    const node = knowledge(doc, a.id);
    const state = node.meta.memory || {};
    const filters = L.retrievalFilters(doc.plugins?.memory?.settings?.retrieval, state.filters, a.filters);
    const ids = [...new Set(L.sourcesOf(node))];
    const entries = entriesFor(doc, ctx.map, ids);
    const { limit, maxChars } = filters;
    const matches = filtered(entries.map((entry) => ({ entry })), filters, ctx, L, walk, state).map((x) => x.summary);
    let chars = 0, skipped = 0;
    const picked = [];
    for (const s of matches) {
      if (picked.length >= limit) break;
      s.body();
      if (chars + s.chars > maxChars) { skipped++; continue; }
      picked.push(s);
      chars += s.chars;
      if (chars === maxChars) break;
    }
    const token = digest([ctx.map, node.id, node.meta.system.revision, node.text, node.note, filters,
      picked.map((s) => [s.entry.id, s.version])]);
    if (a.token !== undefined && token !== a.token) throw localizedError(t('The knowledge or the originals changed. Check the originals again'));
    const stats = { total: ids.length, deep: entries.length, matched: matches.length, selected: picked.length, chars, skipped, lastMergedAt: state.lastMergedAt };
    return { node, filters, stats, picked, token };
  }
  const S = { type: 'string' }, O = { type: 'object' };
  api.tool({
    name: 'retrieve_originals',
    description: t('Retrieve the deep originals of a knowledge node with filters. id = knowledge ID. preview:true returns only the list. filters: order(updated/created/sunk),limit,maxChars,since,until,days,query,exclude,tags:[{key,value?,exclude?}],author(all/user/ai),changesOnly. token checks against the preview.'),
    params: { id: S, filters: O, token: S, preview: { type: 'boolean' } }, required: ['id'],
    run(doc, a, ctx) {
      const { node, filters, stats, picked, token } = select(doc, a, ctx);
      const items = picked.map((s) => a.preview
        ? { id: s.entry.id, title: oneLine(s.entry.node.text, 80), chars: s.chars, updated: s.updated ? dayOf(s.updated) : '', author: s.author }
        : { id: s.entry.id, text: s.body() });
      return { ...stats, token, filters, items, ...(!a.preview ? { knowledge: { id: node.id, text: node.text, note: node.note || '' } } : {}) };
    },
  });
  api.tool({
    name: 'save_original_filters', mutates: true, params: { id: S, filters: O, reset: { type: 'boolean' } }, required: ['id'],
    description: t('Save the retrieval filters of this knowledge. reset:true returns to those of the map.'),
    run(doc, a, ctx) {
      const node = knowledge(doc, a.id);
      const state = node.meta.memory ??= {};
      if (a.reset) delete state.filters;
      else state.filters = L.retrievalFilters(doc.plugins?.memory?.settings?.retrieval, a.filters);
      touch(node, ctx.actor, 'originals-filters', ctx.ts);
      return { id: node.id, filters: state.filters || null };
    },
  });
  api.tool({
    name: 'apply_knowledge', mutates: true,
    description: t('Give the same id, filters, and token as in retrieve_originals, and the rebuilt note (and text if needed). Updates the knowledge and records the originals as merged in one step.'),
    params: { id: S, filters: O, token: S, text: S, note: S }, required: ['id', 'token', 'note'],
    run(doc, a, ctx) {
      if (!a.token || typeof a.note !== 'string' || !a.note.trim() || (a.text !== undefined && (typeof a.text !== 'string' || !a.text.trim()))) throw localizedError(t('Check the originals and provide the rebuilt note first'));
      const { node, picked } = select(doc, a, ctx);
      if (!picked.length) throw localizedError(t('There are no originals to merge'));
      if (a.text !== undefined) node.text = a.text;
      node.note = a.note;
      const state = node.meta.memory ??= {};
      state.merged = Object.fromEntries(L.sourcesOf(node).filter((id) => state.merged?.[id]).map((id) => [id, state.merged[id]]));
      for (const s of picked) state.merged[s.entry.id] = s.version;
      state.lastMergedAt = ctx.ts;
      touch(node, ctx.actor, 'knowledge-rebuild', ctx.ts);
      return { id: node.id, merged: picked.length, lastMergedAt: ctx.ts };
    },
  });
}

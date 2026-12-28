// Merging and splitting go through the same check. Saved as one change; the earlier knowledge is archived with its
// branch if needed.
import { createHash } from 'node:crypto';
import { localizedError, textFor } from '../../shared/t.js';

const { t, tn } = textFor(import.meta.url);

export function registerOrganization(api, L, sink, ensureDefs, entriesFor) {
  const { walk, findNode, normalizeNode, touch } = api.model;
  const unique = (ids) => [...new Set(ids)];
  const check = (doc, a, ctx) => {
    const root = findNode(doc, a.id);
    if (!root || !L.isKnowledge(root.node)) throw localizedError(t('The knowledge was not found'));
    const target = root.node;
    const original = unique(L.sourcesOf(target));
    let refs, retire, parts = [], sources = [], duplicate = 0;
    const mode = a.mode;
    if (mode === 'merge') {
      const ids = unique(a.ids || []);
      if (!ids.length || ids.includes(target.id)) throw localizedError(t('Choose other knowledge or branches to merge'));
      sources = ids.map((id) => {
        const f = findNode(doc, id);
        if (!f?.parent || root.path.some((n) => n.id === id) || f.path.some((n) => ids.includes(n.id))) throw localizedError(t('The root, ancestors of the target, and overlapping branches cannot be merged'));
        return f.node;
      });
      const links = [...original, ...sources.flatMap((n) => L.sourcesOf(n).length ? L.sourcesOf(n) : [n.id])];
      if (links.includes(target.id)) throw localizedError(t('Knowledge cannot be its own original'));
      refs = unique(links);
      duplicate = links.length - refs.length;
      retire = ids;
    } else if (mode === 'children' || mode === 'siblings') {
      if (!original.length || !Array.isArray(a.parts) || a.parts.length < 2) throw localizedError(t('Specify at least two parts'));
      if (mode === 'siblings' && !root.parent) throw localizedError(t('The root can only be split into children'));
      const allowed = new Set(original);
      parts = a.parts.map((p) => {
        const ids = unique(p.ids || []), text = String(p.text || '').trim();
        if (!text || !ids.length || ids.some((id) => !allowed.has(id))) throw localizedError(t('Each part needs a heading and originals of the earlier knowledge'));
        return { text, note: String(p.note || ''), ids };
      });
      const links = parts.flatMap((p) => p.ids);
      refs = unique(links);
      if (refs.length !== original.length) throw localizedError(tn('{count} originals are not assigned to any part', original.length - refs.length));
      duplicate = links.length - refs.length;
      retire = mode === 'siblings' ? [target.id] : [];
    } else throw localizedError(t('Choose an action'));
    // An original on the surface could no longer be read by its branch ID if it were archived inside another branch.
    const nested = new Set(), linked = new Set(refs);
    walk(doc.root, (n) => { for (const id of L.sourcesOf(n)) linked.add(id); });
    for (const id of retire) walk(findNode(doc, id).node, (n) => {
      if (id !== n.id && linked.has(n.id)) nested.add(n.id);
    });
    if (nested.size) throw localizedError(t('A branch to merge contains originals that are on the surface. Archive those originals on their own first, or split into children'));
    const live = new Set();
    walk(doc.root, (n) => { live.add(n.id); });
    const deep = refs.filter((id) => !live.has(id));
    if (deep.length && entriesFor(doc, ctx.map, deep).length !== deep.length) throw localizedError(t('Some originals were not found. Check the references'));
    const token = createHash('sha256').update(JSON.stringify([ctx.map, mode, target, sources, parts, a.text, a.note, refs])).digest('hex');
    const preview = { token, mode, id: target.id, count: refs.length, duplicate, retire, nodes: retire.reduce((c,id) => c + L.countNodes(findNode(doc,id).node), 0), parts: parts.map((p) => ({ text: p.text, count: p.ids.length })) };
    return { root, target, refs, sources, parts, retire, preview };
  };
  const S = { type: 'string' }, A = { type: 'array', items: S };
  const params = { id: S, mode: S, ids: A, text: S, note: S, parts: { type: 'array', items: { type: 'object' } } };
  api.tool({
    name: 'plan_knowledge', description: t('Check merging or splitting knowledge. id = knowledge to keep. mode=merge takes in the knowledge or new branches in ids and removes duplicate originals. mode=children / siblings assigns all originals with parts:[{text,note?,ids:[original IDs]}]; originals may be shared.'),
    params, required: ['id','mode'], run: (doc, a, ctx) => check(doc, a, ctx).preview,
  });
  api.tool({
    name: 'organize_knowledge', mutates: true, description: t('Merge or split with the same arguments as plan_knowledge plus the checked token. When merging or splitting into siblings, the earlier knowledge is archived with its branch.'),
    params: { ...params, token: S }, required: ['id','mode','token'],
    run(doc, a, ctx) {
      const { root, target, refs, sources, parts, retire, preview } = check(doc, a, ctx);
      if (preview.token !== a.token) throw localizedError(t('The nodes changed. Check the contents again'));
      const made = [];
      const state = target.meta.memory || {};
      if (a.mode === 'merge') {
        const existing = new Set(L.sourcesOf(target));
        target.meta.attrs[L.SRC] = refs.join(' ');
        // Carry over merged versions only to the matching originals. Do not mark all unprocessed originals as
        // processed.
        const merged = { ...state.merged };
        for (const source of sources) for (const id of L.sourcesOf(source)) {
          if (!existing.has(id) && source.meta.memory?.merged?.[id]) merged[id] = source.meta.memory.merged[id];
        }
        if (Object.keys(merged).length) target.meta.memory = { ...state, merged };
        target.note = String(a.note ?? [target.note, ...sources.map((n) => [n.text, n.note].filter(Boolean).join('\n'))].filter(Boolean).join('\n\n'));
      } else {
        const child = a.mode === 'children';
        const parent = child ? target : root.parent;
        let index = child ? parent.children.length : root.index;
        for (const p of parts) {
          const memory = { ...state, merged: Object.fromEntries(p.ids.filter((id) => state.merged?.[id]).map((id) => [id, state.merged[id]])) };
          const n = { text: p.text, note: p.note, meta: { attrs: { [L.SRC]: p.ids.join(' ') }, memory } };
          normalizeNode(n, ctx.actor, ctx.ts, new Set());
          parent.children.splice(index++, 0, n);
          made.push(n.id);
        }
        if (child) {
          delete target.meta.attrs[L.SRC];
          delete target.meta.memory;
          if (a.note !== undefined) target.note = String(a.note);
          target.collapsed = false;
        }
      }
      if (a.mode !== 'siblings') {
        if (a.text?.trim()) target.text = a.text.trim();
        touch(target, ctx.actor, a.mode === 'merge' ? 'knowledge-merge' : 'knowledge-split', ctx.ts);
      }
      ensureDefs(doc, true);
      if (retire.length) sink(doc, { ids: retire }, ctx, made.length ? made : [target.id]);
      return { ...preview, made };
    },
  });
}

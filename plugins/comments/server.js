// Comments to AI (server part): unsent drafts on nodes, groups, tags, and references, sent to the AI together later.
// - The tools (comment_node / remove_comment / clear_comments / list_comments / set_comment_presets) are called by
// their own names (expose).
// They fail in maps where the plugin is off, but the data stays
// - map.pendingComments of get_state (api.stateInfo), and one line with the number of unsent comments in the state
// attached for AI agents (api.context)
// shared/model.js defines the comment data, such as where comments can be and how they are listed (COMMENT_KINDS,
// commentTarget, commentedTargets)
import { textFor, localizedError } from '../../shared/t.js';

const { t: localized } = textFor(import.meta.url);

export default function (api) {
  const { ulid, oneLine, findNode, pathText, COMMENT_KINDS, COMMENT_INTENTS, parseIntent, commentTarget, commentedTargets } = api.model;
  const S = { type: 'string' }, B = { type: 'boolean' }, A = (items = S) => ({ type: 'array', items }), O = { type: 'object' };
  // State of a screen item when the comment was added (from comment mode, pointmode.js). Only known entries are kept,
  // shortened to a maximum length
  const ABOUT_KEYS = ['where', 'item', 'part', 'value', 'tooltip', 'placeholder', 'windowNote', 'code'];
  const cleanAbout = (x) => {
    if (!x || typeof x !== 'object') return null;
    const o = {};
    for (const k of ABOUT_KEYS) if (x[k] != null && (x[k] !== '' || k === 'value')) o[k] = String(x[k]).slice(0, k === 'value' ? 3000 : 400);
    if (Number.isFinite(x.lines)) o.lines = x.lines;
    // Where the display texts come from (textSources in app/textplace.js)
    if (Array.isArray(x.texts)) {
      const texts = x.texts.slice(0, 3).filter((s) => s?.en && s.file).map((s) => Object.fromEntries(['en', 'file', 'area', 'role'].filter((k) => s[k]).map((k) => [k, String(s[k]).slice(0, k === 'en' ? 400 : 100)])));
      if (texts.length) o.texts = texts;
    }
    if (x.node?.id) o.node = { id: String(x.node.id).slice(0, 40), text: String(x.node.text || '').slice(0, 200) };
    return Object.keys(o).length ? o : null;
  };
  const idsOf = (a) => (a.ids && a.ids.length ? a.ids : a.id ? [a.id] : []);
  const kindLabels = { node: localized('nodes'), group: localized('groups'), attr: localized('tags and attributes'), ref: localized('references'), ui: localized('screen controls') };
  function needTarget(doc, kind = 'node', id) {
    if (!COMMENT_KINDS.includes(kind || 'node')) throw localizedError(localized('kind must be node, group, attr, ref, or ui'));
    const t = commentTarget(doc, kind || 'node', id);
    if (!t) throw localizedError(localized('Comment target not found ({value1}): {value2}', { value1: kindLabels[kind || 'node'], value2: id }));
    return t;
  }

  api.tool({
    name: 'comment_node', expose: true, mutates: true,
    description: localized('Add or update an unsent comment on a node, group, tag, reference, or browser control. Use intent ask, edit, check, or ok.'),
    params: { kind: S, id: S, ids: A(), text: S, intent: S, toggle: B, about: O }, required: ['text'],
    run: (doc, a, ctx) => {
      const p = parseIntent(a.text || ''), text = p.text, intent = a.intent || p.intent;
      if (!text) throw localizedError(localized('Enter text for the comment'));
      if (intent && !COMMENT_INTENTS.includes(intent)) throw localizedError(localized('intent must be ask, edit, check, or ok'));
      const ts = idsOf(a).map((id) => needTarget(doc, a.kind, id));
      if (!ts.length) throw localizedError(localized('Specify id or ids'));
      const has = (t) => t.get().some((c) => c.text === text);
      if (a.toggle && ts.every(has)) {
        for (const t of ts) t.set(t.get().filter((c) => c.text !== text));
        return { removed: ts.length };
      }
      let added = 0;
      for (const t of ts) { if (a.toggle && has(t)) continue; t.set([...t.get(), { id: ulid(), text, ...(intent ? { intent } : {}), ...(cleanAbout(a.about) ? { about: cleanAbout(a.about) } : {}), at: ctx.ts, by: ctx.actor }]); added++; }
      return { added };
    },
  });
  api.tool({
    name: 'remove_comment', expose: true, mutates: true, description: localized('Remove one draft comment by target and comment ID.'),
    params: { kind: S, id: S, commentId: S }, required: ['id'],
    run: (doc, a) => {
      const t = needTarget(doc, a.kind, a.id), before = t.get().length;
      const next = a.commentId ? t.get().filter((c) => c.id !== a.commentId) : [];
      t.set(next);
      return { removed: before - next.length };
    },
  });
  api.tool({
    name: 'clear_comments', expose: true, mutates: true,
    description: localized('Clear unsent comments. Specify targets [{kind, id, commentIds}] to clear only selected items, or only the given comments of a target.'),
    params: { ids: A(), targets: A(O), kind: S },
    run: (doc, a) => {
      let cleared = 0;
      const picked = [...(a.ids || []).map((id) => ({ kind: 'node', id })), ...(a.targets || [])];
      const list = picked.length ? picked.map((x) => ({ t: commentTarget(doc, x.kind || 'node', x.id), only: x.commentIds })).filter((x) => x.t) : commentedTargets(doc).filter((x) => !a.kind || x.kind === a.kind).map((x) => ({ t: commentTarget(doc, x.kind, x.id) }));
      for (const { t, only } of list) { const all = t.get(), rest = only ? all.filter((c) => !only.includes(c.id)) : []; cleared += all.length - rest.length; if (rest.length !== all.length) t.set(rest); }
      return { cleared };
    },
  });
  api.tool({
    name: 'list_comments', expose: true, description: localized('List unsent comments grouped by target, including node IDs or reference information where applicable.'),
    params: { kind: S },
    run: (doc, a) => commentedTargets(doc).filter((x) => !a.kind || x.kind === a.kind).map((x) => {
      const base = { kind: x.kind, kindLabel: kindLabels[x.kind], id: x.id, name: x.name, comments: x.comments };
      if (x.kind === 'node') return { ...base, nodeId: x.id, text: oneLine(x.obj.text), path: pathText(findNode(doc, x.id)) };
      if (x.kind === 'group') return { ...base, nodeIds: x.obj.nodeIds };
      if (x.kind === 'ref') return { ...base, path: x.obj.path, role: x.obj.role };
      return base;
    }),
  });
  api.tool({
    name: 'set_comment_presets', expose: true, mutates: true, description: localized('Save the preset comments for a target type. Use null to restore built-in presets.'),
    params: { kind: S, presets: { type: ['array', 'null'], items: S } },
    run: (doc, a) => {
      const kind = a.kind || 'node';
      if (!COMMENT_KINDS.includes(kind) && kind !== 'value') throw localizedError(localized('kind must be node, group, attr, ref, or value'));
      const list = [...new Set((a.presets || []).map((x) => String(x).trim()).filter(Boolean))];
      const st = doc.settings;
      if (kind === 'node') { if (list.length) st.commentPresets = list; else delete st.commentPresets; return { kind, presets: st.commentPresets || null }; }
      const by = { ...(st.commentPresetsFor || {}) };
      if (list.length) by[kind] = list; else delete by[kind];
      if (Object.keys(by).length) st.commentPresetsFor = by; else delete st.commentPresetsFor;
      return { kind, presets: by[kind] || null };
    },
  });

  // ---------- map.pendingComments of get_state (only the numbers; list_comments has the contents) ----------
  const counts = (doc) => {
    const commented = commentedTargets(doc);
    const total = commented.reduce((s, x) => s + x.comments.length, 0);
    const byKind = commented.some((x) => x.kind !== 'node') ? Object.fromEntries(COMMENT_KINDS.map((k) => [k, commented.filter((x) => x.kind === k).reduce((s, x) => s + x.comments.length, 0)])) : null;
    return { total, byKind };
  };
  api.stateInfo({ id: 'comments', run: (doc) => { const c = counts(doc); return { pendingComments: c.total, ...(c.byKind ? { pendingCommentsByKind: c.byKind } : {}) }; } });

  // ---------- State attached for AI agents: one line, only if there are unsent comments ----------
  api.context({ id: 'comments', run: (doc, ctx) => { const c = counts(doc); return c.total ? { head: [localized('The user has {count} unsent draft comments. Wait until the user sends them.', { count: c.total }).in(ctx.locale)] } : {}; } });
}
